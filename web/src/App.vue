<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, toRaw, triggerRef, watch } from 'vue';
import {
  COLLECT_MARGIN_M, hasHomeListings, inGus, isPartialMiss, isRunFailure, nearReason, NOTICE_SHORT, noticeSection, noticeSourcesOf, RUN_ALL_SOURCES, RUN_PARALLEL_SITES, RUN_SCOPES, SOURCE_LABEL,
  type RunSiteProgress,
  type AppState, type Area, type AuctionResultSummary, type AuctionResultView, type CollectionPriceLimits, type CourtRegionStat, type DealType, type ExplainRow, type HouseTradeSummary, type ListingView, type MarketView as MarketData,
  type NoticeSection, type NoticeSourceId, type NoticeSourceStatus, type NoticeView, type RunPreview, type RunScope, type SeenRef, type SourceId, type Verdict,
} from '../../shared/types';
import { api } from './api';
import { commonPricesForRun, loadCommonCollectionPrices, saveCommonCollectionPrices } from './commonCollectionPrices';
import { loadRunTargetPreferences, saveRunTargetPreferences } from './runTargetPreferences';
import { createRevisionRefresh } from './refresh';
import { createListingsSync } from './listingsSync';
import { isPick, NOTE_MAX, onMarks, picksOnly, touchMarks } from './marks';
import { reloadZones, zonesNeedReload } from './redevZones';
import { DEFAULT_FILTERS, FILTER_DEALS, filterJudge, loadFilters, passes, plainFilters, saveFilters, type Filters } from './filters';
import { dateTime, radiusText } from './format';
import { collectedSince, DAY_MS, latestBySite, sameLatest, siteLatest } from './freshness';
import { primaryAreas, selectedArea } from '../../shared/regions';
import { keyedMemo } from '../../shared/memo';
import { looksSimilar } from '../../shared/similar';
import AlertsTab from './components/AlertsTab.vue';
import AptView from './components/AptView.vue';
import AreaSettings from './components/AreaSettings.vue';
import AuctionView from './components/AuctionView.vue';
import BrowseQueue from './components/BrowseQueue.vue';
import FilterPanel from './components/FilterPanel.vue';
import ListingCard from './components/ListingCard.vue';
import ListingDetail from './components/ListingDetail.vue';
import LineView from './components/LineView.vue';
import MarketView from './components/MarketView.vue';
import NoticesView from './components/NoticesView.vue';
import Overview from './components/Overview.vue';
import RoomsView from './components/RoomsView.vue';
import RunHistory from './components/RunHistory.vue';
import RunPreviewDialog from './components/RunPreviewDialog.vue';
import SitesTab from './components/SitesTab.vue';
import SubscriptionsView from './components/SubscriptionsView.vue';
import SupportView from './components/SupportView.vue';
import FraudView from './components/FraudView.vue';
import ChecklistView from './components/ChecklistView.vue';
import { setAreaEnabled, toggleStationArea, type CatalogStation } from './areaActions';
import { aptKindOf } from './apt';
import { auctionKindOf, inAuctionKind, isAuction, originalUrl, sortAuctions, type AuctionKind } from './auction';
import { kindOf } from './kinds';
import { MODULAR_LINKS } from './modular';
import { isPastNotice } from './notices';
import { isRoomStay, sortRooms } from './rooms';
import { updateRentRate } from './rentRate';
import { siteLinks } from './siteLinks';

type Tab = 'overview' | 'marked' | 'auction' | 'plot' | 'apt' | 'line' | 'market' | 'subs' | 'rooms' | 'notices' | 'support' | 'fraud' | 'checklist' | 'sites' | 'runs' | 'areas' | 'alerts';
const TABS: Tab[] = ['overview', 'marked', 'auction', 'plot', 'apt', 'line', 'market', 'subs', 'rooms', 'notices', 'support', 'fraud', 'checklist', 'sites', 'runs', 'areas', 'alerts'];

/** 머리 줄 높이(px). 필터 칸이 그 아래에 붙어 따라 내려온다(--app-header-height). */
const headerEl = ref<HTMLElement | null>(null);
const headerHeight = ref(80);
let headerObserver: ResizeObserver | undefined;

// 마지막으로 연 탭을 다음에 열어도 그대로 보여 준다. 주소에 ?tab=이 있으면(조회 알림을 눌러 열었을 때) 그 탭을 먼저 연다.
// ?tab=news(매매와 전월세 새 소식 알림)는 매물 탭을 연다. 새 매물은 가격대마다 붙은 신규 표시와 지도로 본다.
// 예전 탭 이름 관심(star)과 숨김함(hidden)은 표시한 매물 탭(marked)의 그 종류로 연다.
const OLD_MARKED: Record<string, Verdict> = { star: 'star', hidden: 'discard' };
const rawSaved = localStorage.getItem('hnw-tab');
const urlParam = new URLSearchParams(location.search).get('tab');
const oldMarked = OLD_MARKED[urlParam ?? ''] ?? OLD_MARKED[rawSaved ?? ''];
const savedTab = (rawSaved && OLD_MARKED[rawSaved] ? 'marked' : rawSaved) as Tab | null;
const urlTab = (urlParam === 'news' ? 'overview' : urlParam && OLD_MARKED[urlParam] ? 'marked' : urlParam) as Tab | null;
const tab = ref<Tab>(urlTab && TABS.includes(urlTab) ? urlTab : savedTab && TABS.includes(savedTab) ? savedTab : 'overview');
if (urlParam) history.replaceState(null, '', location.pathname);
const state = ref<AppState | null>(null);
// 매물은 수만 건이라 깊은 감시(ref)를 걸면 받을 때마다 화면이 몇 초씩 멈춘다. 목록을 통째로 바꿀 때만 다시 그린다(직접 고치면 triggerRef).
// 새로 받을 때는 바뀐 매물만 새 객체로 바꾼 배열이 오고(listingsSync), 바뀐 매물이 없으면 배열도 그대로다.
const listings = shallowRef<ListingView[]>([]);
const filters = ref(loadFilters());
/** 필터의 평범한 복사본. 매물을 도는 계산은 filters 대신 이것을 반복 밖에서 한 번 읽는다(plainFilters 설명). */
const filtersNow = computed(() => plainFilters(filters.value));
const error = ref<string | null>(null);
/** 대시보드 서버와 연결이 끊겼을 때만 보이고, 다시 연결되면 사라진다. */
const connectionError = ref<string | null>(null);
const selected = ref(0);
/** '출처 보기' 창의 매물과 그 매물을 모은 조회 화면. 목록에는 스크린샷이 있는지(sourceShot)만 와서 열 때 따로 받는다. */
const sourceOf = ref<{ listing: ListingView; ref: SeenRef } | null>(null);
const rawOf = ref<{ listing: ListingView; explain: ExplainRow[]; raw: unknown } | null>(null);

async function showRaw(l: ListingView) {
  try {
    const data = await api.raw(l.id);
    rawOf.value = { listing: l, ...data };
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function showSource(l: ListingView) {
  try {
    const ref = await api.source(l.id);
    if (ref) sourceOf.value = { listing: l, ref };
    else error.value = '이 매물을 모은 조회 기록이 없습니다.';
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
const runsKey = ref(0);
const showLog = ref(false);

const visibleMode = ref(localStorage.getItem('hnw-visible') !== 'false');
watch(visibleMode, (v) => {
  localStorage.setItem('hnw-visible', String(v));
  // 자동 확인도 같은 방식(창 띄우기/조용히)으로 돈다.
  void api.setAutoCheck({ visible: v }).catch(() => {});
});

/** 자동 확인 시각 고르기: 06:00 ~ 23:30, 30분 간격(법원경매는 01~06시 쉼). 저장된 시각이 목록에 없으면 끼워 넣는다. */
const AUTO_TIMES = Array.from({ length: 36 }, (_, i) => `${String(6 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const autoTimes = computed(() => {
  const a = state.value?.autoCheck;
  const extra = [a?.time, a?.noticeTime].filter((t): t is string => !!t && !AUTO_TIMES.includes(t));
  return extra.length ? [...new Set([...AUTO_TIMES, ...extra])].sort() : AUTO_TIMES;
});
/** 자동 확인 시각('off'면 끄기)이나 요일(null이면 매일), 공고 확인 시각('off'면 끄기)을 바꾼다. */
async function setAutoCheck(body: { time?: string; day?: number | null; noticeTime?: string }) {
  error.value = null;
  const off = (v: string) => (v === 'off' ? null : v);
  try {
    await api.setAutoCheck(
      body.noticeTime !== undefined ? { noticeTime: off(body.noticeTime) } : body.time === undefined ? { day: body.day } : { time: off(body.time) },
    );
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
  await refreshState().catch(() => {});
}
/** 머리 줄의 자동 확인 글자: '자동 확인 매주 토요일 10:00, 공고 매일 22:30', '자동 확인 매일 22:30', '자동 확인 끔' */
const autoCheckText = computed(() => {
  const a = state.value?.autoCheck;
  const full = a?.time ? `자동 확인 ${a.day === null ? '매일' : `매주 ${'일월화수목금토'[a.day]}요일`} ${a.time}` : '자동 확인 끔';
  return a?.noticeTime ? `${full}, 공고 매일 ${a.noticeTime}` : full;
});watch(filters, (f) => saveFilters(f), { deep: true });

/** 켜진 지역. 10초마다 상태를 새로 받아도 내용이 같으면 전과 같은 배열을 돌려준다(목록과 지도가 괜히 다시 계산되지 않게). */
let areasCache: Area[] = [];
const areas = computed(() => {
  const next = state.value?.areas.filter((a) => a.enabled) ?? [];
  if (JSON.stringify(next) === JSON.stringify(areasCache)) return areasCache;
  areasCache = next;
  return next;
});
const running = computed(() => state.value?.running ?? null);

// 사이트 바로 가기. 지도 사이트는 고른 지역 가운데로 연다(고른 지역은 다음에 열어도 유지).
const linkAreaId = ref(Number(localStorage.getItem('hnw-link-area')) || null);
watch(linkAreaId, (id) => localStorage.setItem('hnw-link-area', String(id ?? '')));
const linkArea = computed(() => areas.value.find((a) => a.id === linkAreaId.value) ?? areas.value[0] ?? null);
const links = computed(() => siteLinks(linkArea.value, state.value?.stations ?? []));

// 사이트 탭. 'all'은 모든 사이트를 한 목록으로 본다. 고른 사이트는 다음에 열어도 유지한다.
// 법원경매와 온비드는 경매 탭, 코리빙 사이트는 고시원과 쉐어 탭에서 본다(고방은 원룸과 투룸만 여기에).
type Site = SourceId | 'all';
const SITES = (Object.keys(SOURCE_LABEL) as SourceId[]).filter(hasHomeListings);
const savedSite = localStorage.getItem('hnw-site');
const site = ref<Site>(savedSite && (savedSite === 'all' || (SITES as string[]).includes(savedSite)) ? (savedSite as Site) : 'all');
watch(site, (s) => {
  localStorage.setItem('hnw-site', s);
  selected.value = 0;
});
const inSite = (l: ListingView) => site.value === 'all' || l.source === site.value;
/** 사이트 칸으로 고르는 목록 탭(표시한 매물). 매물 탭은 가격대 안에서 사이트를 고른다. */
const usesSiteTabs = computed(() => tab.value === 'marked');

/** 지금 있는 매물(버림 뺌). 필터 칸의 '관심이나 문의한 매물만 보기'를 켜면 그 매물만 남는다. */
const current = computed(() =>
  listings.value.filter((l) => l.status === 'active' && l.verdict !== 'discard' && (!picksOnly.value || isPick(l))),
);
/** 켜진 지역 반경(+모을 때 여유) 안인지. 위치를 모르면 밖으로 본다. */
const insideMargin = (l: ListingView) =>
  !!selectedArea(l, areas.value, COLLECT_MARGIN_M);
/** 서울 아파트 탭에서만 보는 매물: 서울 아파트 경매와 공매, 매매 중 켜진 지역 반경(+여유) 밖(고른 구라서 모은 것) */
const farApt = (l: ListingView) => !!l.apt && aptKindOf(l) !== null && !insideMargin(l);
/** 켜진 지역마다 매물 객체 → 먼 서울 아파트인지. 변화분을 받아도 바뀌지 않은 매물은 다시 따지지 않는다. */
const farMemo = keyedMemo<boolean>(4);
/** 회사 근처 탭(매물, 경매, 집터, 고시원과 쉐어)에 보이는 매물: 먼 서울 아파트는 뺀다 */
const nearCurrent = computed(() => {
  const far = farMemo(JSON.stringify(areas.value));
  return current.value.filter((l) => {
    if (!l.apt) return true;
    let v = far.get(l);
    if (v === undefined) far.set(l, (v = farApt(l)));
    return !v;
  });
});
/** 매물이 보이는 곳: 매매와 전월세(매물 탭), 경매 탭, 고시원과 쉐어 탭. 표시한 매물 탭에는 모두 보인다. */
type Section = 'home' | 'auction' | 'room';
const sectionOf = (l: ListingView): Section => (isAuction(l) ? 'auction' : isRoomStay(l) ? 'room' : 'home');
const homes = computed(() => nearCurrent.value.filter((l) => sectionOf(l) === 'home'));
/** 노선 탭이 역마다 세는 매물: 매매와 전월세 전체(켜진 지역 밖 포함) */
const lineListings = computed(() => current.value.filter((l) => sectionOf(l) === 'home'));
/** 필터 거래 유형 칸: 단기는 단기 매물이 있을 때(지역 반경 밖 포함, 거래 유형 필터는 빼고)나 골라 둔 때만 보인다. */
const dealChoices = computed<DealType[]>(() => {
  const f = filtersNow.value;
  const loose = filterJudge({ ...f, deals: [], insideAreas: false }, areas.value);
  const short = f.deals.includes('short') || homes.value.some((l) => loose.dealOptions(l, 'short').length > 0);
  return FILTER_DEALS.filter((d) => d !== 'short' || short);
});
const byNewest = (a: ListingView, b: ListingView) => b.firstSeenAt.localeCompare(a.firstSeenAt);
const hasNews = (l: ListingView) => l.isNew || !!l.priceChange;
/** 매물 탭 이름 옆 빨간 점: 거래 유형을 빼고 필터를 통과한 매매와 전월세 중 새 소식이 있는 수 */
const homeNews = computed(() => {
  const judge = filterJudge({ ...filtersNow.value, deals: [] }, areas.value);
  return homes.value.filter((l) => hasNews(l) && judge.passes(l)).length;
});
/** 표시한 매물 탭의 종류 칸(관심, 별로, 버림). 고른 것은 localStorage 'hnw-marked-kind'. */
const MARKED_KINDS: { id: Verdict; label: string; empty: string }[] = [
  { id: 'star', label: '관심', empty: '관심 표시한 매물이 없습니다. 매물에서 ★ 관심(S)을 누르세요.' },
  { id: 'meh', label: '별로', empty: '별로로 표시한 매물이 없습니다. 매물에서 별로(B)를 누르세요.' },
  { id: 'discard', label: '버림', empty: '버린 매물이 없습니다.' },
];
const savedMarkedKind = localStorage.getItem('hnw-marked-kind') as Verdict | null;
const markedKind = ref<Verdict>(oldMarked ?? (MARKED_KINDS.some((k) => k.id === savedMarkedKind) ? savedMarkedKind! : 'star'));
watch(markedKind, (k) => {
  localStorage.setItem('hnw-marked-kind', k);
  selected.value = 0;
});
const marked = computed(() => listings.value.filter((l) => l.verdict === markedKind.value && inSite(l)).sort(byNewest));
/** 종류마다 표시한 매물 수(사이트 상관없이) */
const markedCounts = computed(() => Object.fromEntries(MARKED_KINDS.map((k) => [k.id, listings.value.filter((l) => l.verdict === k.id).length])) as Record<Verdict, number>);

/** 표시한 매물 탭의 사이트 칸: 사이트마다 고른 종류의 매물 수와 새 소식 수. */
const siteTabs = computed(() => {
  const base = listings.value.filter((l) => l.verdict === markedKind.value);
  const count = (s: Site) => {
    const list = s === 'all' ? base : base.filter((l) => l.source === s);
    return { total: list.length, news: list.filter(hasNews).length };
  };
  return [
    { id: 'all' as Site, label: '모든 사이트', ...count('all') },
    ...SITES.map((s) => ({ id: s as Site, label: SOURCE_LABEL[s], ...count(s) })),
  ];
});

/** '지역 반경 안만' 때문에 가린 수(shown: 필터를 통과한 수) */
function outsideCount(all: ListingView[], f: Filters, shown: number) {
  if (!f.insideAreas) return 0;
  const loose = { ...f, insideAreas: false };
  const a = areas.value;
  return all.filter((l) => passes(l, loose, a)).length - shown;
}

// ---------- 경매 ----------
/** 경매 탭은 거래 유형과 무옵션 필터를 보지 않는다(나머지 필터는 같이 쓴다). 상가와 토지는 지역 칸과 검색어만 본다(나머지는 집 찾는 조건이라서). */
const auctionFilters = computed(() => ({ ...filtersNow.value, deals: [], noOptionsOnly: false }));
const shopFilters = computed<Filters>(() => {
  const f = filtersNow.value;
  return { ...DEFAULT_FILTERS, areaIds: f.areaIds, insideAreas: f.insideAreas, distanceMax: f.distanceMax, text: f.text };
});
const auctionsAll = computed(() => nearCurrent.value.filter((l) => sectionOf(l) === 'auction'));
/** 경매 탭에서 고른 종류(주거, 상가). 다음에 열어도 유지한다. 단독과 토지는 집터 탭에서 본다. */
const AUCTION_KINDS: AuctionKind[] = ['home', 'shop'];
const savedKind = localStorage.getItem('hnw-auction-kind') as AuctionKind | null;
const auctionKind = ref<AuctionKind>(savedKind && AUCTION_KINDS.includes(savedKind) ? savedKind : 'home');
watch(auctionKind, (k) => localStorage.setItem('hnw-auction-kind', k));
const ofAuctionKind = (l: ListingView) => inAuctionKind(l, auctionKind.value);
/** 매각기일 묶음 안 순서(기본 또는 평당 낮은 순). 다음에 열어도 유지한다. */
const auctionSort = ref<'default' | 'pyeong'>(localStorage.getItem('hnw-auction-sort') === 'pyeong' ? 'pyeong' : 'default');
watch(auctionSort, (s) => localStorage.setItem('hnw-auction-sort', s));
/** 필터를 통과한 경매(주거, 상가, 토지 모두, 탭 숫자에 씀) */
const auctionsBoth = computed(() => {
  const home = auctionFilters.value;
  const shop = shopFilters.value;
  const a = areas.value;
  return sortAuctions(auctionsAll.value.filter((l) => passes(l, auctionKindOf(l) === 'home' ? home : shop, a)), auctionSort.value === 'pyeong');
});
/** 경매 탭 목록: 고른 종류만(키보드 이동도 이 순서) */
const auctions = computed(() => auctionsBoth.value.filter(ofAuctionKind));
/** 경매 탭에 드는 경매(주거와 상가, 탭 숫자에 씀). 땅만 파는 물건은 집터 탭에 있다. */
const auctionsOfTab = computed(() => auctionsBoth.value.filter((l) => auctionKindOf(l) !== 'land'));
const auctionKinds = computed(() => {
  const count = (kind: AuctionKind) => {
    const list = auctionsBoth.value.filter((l) => inAuctionKind(l, kind));
    return { count: list.length, news: list.filter(hasNews).length + lhByKind.value[kind].filter((n) => n.isNew).length };
  };
  return { home: count('home'), house: count('house'), shop: count('shop'), land: count('land') };
});
/** 경매 탭 단독 칸 맨 위 오래된 단독주택 실거래 요약. age는 지은 지 몇 년 넘은 집을 볼지(다음에 열어도 유지). */
const houseAge = ref(Number(localStorage.getItem('hnw-house-age')) || 50);
watch(houseAge, (a) => {
  localStorage.setItem('hnw-house-age', String(a));
  void loadHouseTrades();
});
const houseTrades = ref<HouseTradeSummary | null>(null);
const houseFetching = ref(false);
const houseError = ref<string | null>(null);
async function loadHouseTrades() {
  try {
    houseTrades.value = await api.houseTrades(houseAge.value);
    return true;
  } catch {
    return false;
  }
}
/** 국토부 실거래를 지금 받는다(단독 칸의 '받기') */
async function fetchHouseTrades() {
  houseFetching.value = true;
  houseError.value = null;
  try {
    houseTrades.value = await api.fetchHouseTrades(houseAge.value);
  } catch (e) {
    houseError.value = e instanceof Error ? e.message : String(e);
  } finally {
    houseFetching.value = false;
  }
}
/** 시세 통계 탭 자료. 열어 본 자료와 현재 보고 있는 탭은 저장 자료가 바뀌면 다시 읽는다. */
const market = ref<MarketData | null>(null);
const marketFetching = ref(false);
const marketError = ref<string | null>(null);
const marketLoadError = ref<string | null>(null);
async function loadMarket() {
  try {
    market.value = await api.market();
    marketLoadError.value = null;
    return true;
  } catch (e) {
    marketLoadError.value = `시세 통계를 불러오지 못했습니다. 자동으로 다시 시도합니다. ${e instanceof Error ? e.message : String(e)}`;
    return false;
  }
}
const reloadMarket = () => (market.value || tab.value === 'market' ? loadMarket() : Promise.resolve(true));
/** 시세 통계 자료를 지금 받는다(탭의 '지금 받기') */
async function fetchMarket() {
  marketFetching.value = true;
  marketError.value = null;
  try {
    market.value = await api.fetchMarket();
    marketLoadError.value = null;
  } catch (e) {
    marketError.value = e instanceof Error ? e.message : String(e);
    await loadMarket();
  } finally {
    marketFetching.value = false;
  }
}
watch(tab, (t) => {
  if (t === 'market' && !market.value) void loadMarket();
}, { immediate: true });
/** 켜 둔 지역 근처 구의 법원경매 매각 결과, 그 구들과 서울 전체의 지역별 매각통계와 결과 요약(경매 탭 맨 위 '매각 결과' 칸). 근처 구가 바뀌면 다시 받는다. */
const auctionResults = ref<{ results: AuctionResultView[]; stats: CourtRegionStat[]; compare: AuctionResultSummary[] }>({ results: [], stats: [], compare: [] });
async function loadAuctionResults() {
  try {
    auctionResults.value = await api.auctionResults();
    return true;
  } catch {
    return false;
  }
}
watch(
  () => (state.value?.gus ?? []).join(','),
  (now, before) => {
    if (before && now !== before) void Promise.all([loadAuctionResults(), loadHouseTrades(), reloadMarket()]);
  },
);
/** '지역 반경 안만' 때문에 가린 경매 수(고른 종류) */
function auctionsOutsideOf(kind: AuctionKind, shown: number) {
  if (!filtersNow.value.insideAreas) return 0;
  const home = { ...auctionFilters.value, insideAreas: false };
  const shop = { ...shopFilters.value, insideAreas: false };
  const a = areas.value;
  const all = auctionsAll.value.filter((l) => inAuctionKind(l, kind));
  return all.filter((l) => passes(l, auctionKindOf(l) === 'home' ? home : shop, a)).length - shown;
}
const auctionsOutside = computed(() => auctionsOutsideOf(auctionKind.value, auctions.value.length));

// ---------- 집터 ----------
/** 집터 탭: 집을 지을 땅이나 헐고 지을 헌 집. 경매의 단독과 토지, 매매 매물 중 단독주택과 토지. 고른 칸은 다음에 열어도 유지한다. */
const PLOT_KINDS: AuctionKind[] = ['house', 'land'];
const savedPlotKind = localStorage.getItem('hnw-plot-kind') as AuctionKind | null;
const plotKind = ref<AuctionKind>(
  savedPlotKind && PLOT_KINDS.includes(savedPlotKind) ? savedPlotKind : savedKind && PLOT_KINDS.includes(savedKind) ? savedKind : 'house',
);
watch(plotKind, (k) => localStorage.setItem('hnw-plot-kind', k));
/** 매매 매물 중 집터 칸에 맞는 것(단독은 거래 유형을 뺀 필터, 토지는 지역 칸과 검색어만). 새 소식 먼저, 그다음 매매가 낮은 순. */
function plotSalesOf(kind: AuctionKind) {
  const judge = filterJudge(kind === 'land' ? shopFilters.value : auctionFilters.value, areas.value);
  const want = kind === 'land' ? 'land' : 'house';
  // 매매가는 한 번만 내 둔다(정렬하면서 견줄 때마다 필터를 다시 돌리지 않게).
  const priced: { l: ListingView; price: number }[] = [];
  for (const l of homes.value) {
    if (kindOf(l) !== want) continue;
    const options = judge.dealOptions(l, 'sale');
    if (options.length) priced.push({ l, price: Math.min(...options.map((p) => p.price ?? Infinity)) });
  }
  return priced.sort((x, y) => Number(hasNews(y.l)) - Number(hasNews(x.l)) || x.price - y.price).map((x) => x.l);
}
/**
 * 집터 탭은 헐고 새로 지을 집과 땅이라 주인이 여럿인 지분 매각은 뺀다(경매 탭에는 '지분' 표시로 그대로 나온다).
 * 다가구와 다중주택은 지분 매각이 아니면 주인이 한 명이라 그대로 둔다.
 */
const plotAuctionsOf = (kind: AuctionKind) => auctionsBoth.value.filter((l) => inAuctionKind(l, kind));
const plotAuctions = computed(() => plotAuctionsOf(plotKind.value).filter((l) => !l.auction?.share));
/** 집터 탭 고른 칸에서 뺀 지분 매각 수 */
const plotShareHidden = computed(() => plotAuctionsOf(plotKind.value).filter((l) => l.auction?.share).length);
const plotSales = computed(() => plotSalesOf(plotKind.value));
/** 집터 탭 목록(화면 순서: 경매 다음 매매 매물). 키보드 이동에 쓴다. */
const plotList = computed(() => [...plotAuctions.value, ...plotSales.value]);
const plotOutside = computed(() => auctionsOutsideOf(plotKind.value, plotAuctions.value.length));
const plotKinds = computed(() => {
  const count = (kind: AuctionKind) => {
    const list = [...plotAuctionsOf(kind).filter((l) => !l.auction?.share), ...plotSalesOf(kind)];
    return { count: list.length, news: list.filter(hasNews).length + lhByKind.value[kind].filter((n) => n.isNew).length };
  };
  return { ...auctionKinds.value, house: count('house'), land: count('land') };
});

// ---------- 서울 아파트 ----------
/** 서울 아파트 탭: 서울 아파트 경매와 공매, 매매 매물(고른 구라서 모은 먼 것과 회사 근처 것 모두). 필터는 탭 안에 따로 있다. */
const aptAll = computed(() => current.value.filter((l) => !!l.apt && aptKindOf(l) !== null));
/** 서울 아파트 탭에서 보이는 매물(화면 순서). 키보드 이동에 쓴다. */
const aptVisible = shallowRef<ListingView[]>([]);
/** 서울 아파트 탭에서 고른 구를 바꾼다(다음 조회부터 그 구의 아파트를 모음). */
async function setAptGus(gus: string[]) {
  error.value = null;
  try {
    await api.setAptGus(gus);
    await refreshState();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
/** 건축물대장 세대수 채우기: 지금 채우는 중과 난 오류(마지막 결과는 state.householdsFill) */
const householdsFill = ref<{ running: boolean; error: string | null }>({ running: false, error: null });
async function fillHouseholds() {
  householdsFill.value = { running: true, error: null };
  try {
    await api.fillHouseholds();
    householdsFill.value = { running: false, error: null };
  } catch (e) {
    householdsFill.value = { running: false, error: e instanceof Error ? e.message : String(e) };
  }
  await Promise.all([refreshListings(), refreshState()]).catch(() => {});
}
/** 집터 재개발 구역 확인: 지금 확인하는 중과 난 오류(마지막 결과는 state.zoneCheck) */
const zoneChecking = ref<{ running: boolean; error: string | null }>({ running: false, error: null });
const zoneCheck = computed(() => ({ ...(state.value?.zoneCheck ?? { key: false, last: null }), checking: zoneChecking.value.running, error: zoneChecking.value.error }));
async function checkZones() {
  zoneChecking.value = { running: true, error: null };
  try {
    await api.checkZones();
    zoneChecking.value = { running: false, error: null };
  } catch (e) {
    zoneChecking.value = { running: false, error: e instanceof Error ? e.message : String(e) };
  }
  await Promise.all([refreshListings(), refreshState()]).catch(() => {});
}
/** 단지 세대수를 넣거나 지운다(같은 단지 물건에 같이 보임). */
async function setHouseholds(key: string, name: string, households: number | null) {
  error.value = null;
  try {
    await api.setHouseholds(key, name, households);
    await refreshListings();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

// ---------- 고시원과 쉐어 ----------
/** 고시원과 쉐어 탭은 거래 유형, 매물 유형, 무옵션 필터를 보지 않는다(모두 월세이고, 종류는 탭 안 종류 칸으로 고름). */
const roomFilters = computed(() => ({ ...filtersNow.value, deals: [], kinds: [], noOptionsOnly: false }));
const roomsAll = computed(() => nearCurrent.value.filter((l) => sectionOf(l) === 'room'));
const rooms = computed(() => {
  const f = roomFilters.value;
  const a = areas.value;
  return sortRooms(roomsAll.value.filter((l) => passes(l, f, a)));
});
const roomsOutside = computed(() => outsideCount(roomsAll.value, roomFilters.value, rooms.value.length));
/** 고시원과 쉐어 탭에서 고른 종류의 매물(화면 순서). 키보드 이동에 쓴다. */
const roomsVisible = shallowRef<ListingView[]>([]);
const roomsView = ref<InstanceType<typeof RoomsView> | null>(null);

// ---------- 공고 ----------
// 임대 공고(SH, LH, 고방, 청약홈 민간임대)는 임대 공고 탭, 신탁 공매 공고는 경매 탭, 청약(분양) 공고는 청약 탭에 보인다.
const notices = ref<NoticeView[]>([]);
const noticeStatus = ref<Partial<Record<NoticeSourceId, NoticeSourceStatus>>>({});
async function loadNotices() {
  try {
    const data = await api.notices();
    notices.value = data.notices;
    noticeStatus.value = data.sources;
    return true;
  } catch {
    return false;
  }
}
// 다른 창에서 공고를 확인했거나 새 공고가 들어오면 다시 받는다.
watch(
  () => state.value?.newNotices,
  (n, before) => {
    if (before !== undefined && n !== before) void loadNotices();
  },
);
const rentNotices = computed(() => notices.value.filter((n) => noticeSection(n) === 'rent'));
const trustNotices = computed(() => notices.value.filter((n) => noticeSection(n) === 'trust'));
const subNotices = computed(() => notices.value.filter((n) => noticeSection(n) === 'subscription'));
/** '지역 반경 안만'이면 켜진 지역 근처 구의 공고만(구를 모르는 공고는 늘 보임) */
const nearOnly = (list: NoticeView[]) => (filters.value.insideAreas ? list.filter((n) => inGus(n.regions, state.value?.gus ?? [])) : list);
/** 임대 공고 탭에 보이는 것 */
const rentShown = computed(() => nearOnly(rentNotices.value));
/** 경매 탭 상가와 토지 칸 위의 LH 공고(상가 공고, 토지 공고, 선착순 계약) */
const lhAll = computed(() => ({
  shop: notices.value.filter((n) => noticeSection(n) === 'shop'),
  land: notices.value.filter((n) => noticeSection(n) === 'land'),
}));
const lhByKind = computed<Record<AuctionKind, NoticeView[]>>(() => ({ home: [], house: [], shop: nearOnly(lhAll.value.shop), land: nearOnly(lhAll.value.land) }));

async function ackNotices(ids: number[]) {
  error.value = null;
  try {
    await api.ackNotices(ids);
    await Promise.all([loadNotices(), refreshState()]);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

/** 매물 탭에서 지금 펼쳐져 보이는 매물(화면 순서). 키보드 이동에 쓴다. */
const overviewVisible = shallowRef<ListingView[]>([]);
const overview = ref<InstanceType<typeof Overview> | null>(null);

const lists: Partial<Record<Tab, { readonly value: ListingView[] }>> = {
  overview: overviewVisible, marked, auction: auctions, plot: plotList, apt: aptVisible, rooms: roomsVisible,
};
const currentList = computed(() => lists[tab.value]?.value ?? []);
const selectedId = computed(() => currentList.value[selected.value]?.id ?? null);
const selectedListing = computed(() => currentList.value[selected.value] ?? null);
/**
 * 사용자가 직접 고른 매물(카드나 지도를 누르거나 ↑↓ 키). 지도는 고른 매물이 이것일 때만 그쪽으로 옮겨 간다.
 * 버림처럼 목록에서 고른 매물이 빠져 같은 순번의 다음 매물이 골라진 때는 지도를 보던 자리에 그대로 둔다
 * (목록은 가격순이라 다음 매물은 대개 다른 동네라서, 지도가 엉뚱한 곳으로 순간이동해 보였다).
 */
const chosenId = ref<string | null>(null);
const panToSelected = computed(() => selectedId.value !== null && selectedId.value === chosenId.value);
watch(tab, (t) => {
  localStorage.setItem('hnw-tab', t);
  selected.value = 0;
});

/** 가격대를 펼치거나 접어도(고시원과 쉐어는 종류를 바꿔도) 고른 매물은 그대로 둔다. */
function setVisible(target: { value: ListingView[] }, owner: Tab, list: ListingView[]) {
  const id = tab.value === owner ? selectedId.value : null;
  target.value = list;
  const i = id ? list.findIndex((l) => l.id === id) : -1;
  if (i >= 0) selected.value = i;
}
const setOverviewVisible = (list: ListingView[]) => setVisible(overviewVisible, 'overview', list);
const setRoomsVisible = (list: ListingView[]) => setVisible(roomsVisible, 'rooms', list);
const setAptVisible = (list: ListingView[]) => setVisible(aptVisible, 'apt', list);

function selectListing(l: ListingView) {
  const i = currentList.value.findIndex((x) => x.id === l.id);
  if (i < 0) return;
  selected.value = i;
  chosenId.value = l.id;
}

/** 필터로 가려진 매물 수. 매물 탭은 매매와 전월세 모든 사이트를, 경매 탭과 집터 탭(경매만)과 고시원과 쉐어 탭은 그 탭 매물을 센다(관심과 숨김함은 필터를 안 씀). */
const hiddenCount = computed(() => {
  if (tab.value === 'overview') {
    const judge = filterJudge(filtersNow.value, areas.value);
    return homes.value.filter((l) => !judge.passes(l)).length;
  }
  if (tab.value === 'auction') return auctionsAll.value.filter(ofAuctionKind).length - auctions.value.length;
  if (tab.value === 'plot') return auctionsAll.value.filter((l) => inAuctionKind(l, plotKind.value)).length - plotAuctions.value.length;
  if (tab.value === 'rooms') return roomsAll.value.length - rooms.value.length;
  return 0;
});

/** 매물 목록을 받는 중인 요청 수와, 한 번이라도 다 받았는지(처음에는 0건이 아니라 불러오는 중으로 보인다) */
const listingsLoading = ref(0);
const listingsLoaded = ref(false);
const MINUTE_MS = 60 * 1000;
/**
 * '새 수집'으로 치는 기준 시각: 지금부터 24시간 전. 날짜로 끊으면 밤늦게 모은 매물의 표시가 자정에 한꺼번에 사라진다.
 * 분 단위로 끊어, 폴링할 때마다 기준이 바뀌어 매물 전체를 다시 훑고 지도 고리를 다시 그리지 않게 한다.
 * 카드와 지도의 'N시간 전 첫 수집' 글자도 이 값을 쓰므로 공용 값(freshness.ts)에 둔다.
 */
function collectedCutoff() {
  return Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS - DAY_MS;
}
collectedSince.value = collectedCutoff();
/**
 * 처음 수집한 지 24시간이 안 된 매물을 둘로 나눈다(새로고침 뒤에도 최초 수집 시각으로 다시 낸다).
 * live는 같은 자리에 먼저 본 매물이 없는 매물로, 지도와 카드에서 노랗게 강조한다.
 * similar는 같은 사이트에서 같은 자리, 층, 면적, 거래 유형의 매물을 먼저 본 적이 있는 매물(sameSpotSince)로, 강조하지 않고 회색 이름표만 단다.
 */
const recentListings = computed(() => {
  const since = collectedSince.value;
  const live = new Set<string>();
  const similar = new Set<string>();
  for (const listing of homes.value) {
    if (!(Date.parse(listing.firstSeenAt) >= since)) continue;
    (listing.sameSpotSince ? similar : live).add(listing.id);
  }
  return { live, similar };
});
const liveListingIds = computed(() => recentListings.value.live);
const similarListingIds = computed(() => recentListings.value.similar);

async function refreshState() {
  collectedSince.value = collectedCutoff();
  state.value = await api.state();
}
/** 지난번에 받은 목록 버전부터 바뀐 매물만 받아 가진 목록에 합친다(서버가 그 버전을 모르면 전체를 받는다). */
const listingsSync = createListingsSync((since) => api.listings(since));
async function refreshListings() {
  listingsLoading.value += 1;
  try {
    listings.value = await listingsSync(() => listings.value);
    collectedSince.value = collectedCutoff();
    // 카드의 '마지막 수집' 이름표가 견줄 사이트별 가장 최근 수집 시각. 바뀌지 않았으면 카드를 다시 그리지 않게 그대로 둔다.
    const latest = latestBySite(listings.value);
    if (!sameLatest(latest, siteLatest.value)) siteLatest.value = latest;
    listingsLoaded.value = true;
  } finally {
    listingsLoading.value -= 1;
  }
}

/** 카드의 환산 월세가 쓰는 전환율: 매물이나 기준금리가 바뀔 때만 다시 낸다(상태는 10초마다 새 객체로 온다). */
const baseRateKey = computed(() => {
  const b = state.value?.baseRate;
  return b ? `${b.value}|${b.date}` : '';
});
/**
 * 마지막으로 전환율을 낸 매물 목록과 기준금리. '봤음'이나 버림처럼 같은 목록의 표시만 바꾼 때(triggerRef)는 가격이 그대로라 다시 내지 않는다.
 * 새로 받은 목록에 바뀐 매물이 하나라도 있으면 새 배열이라 다시 낸다(바뀐 매물의 가격이 중간값을 바꿀 수 있다).
 */
let rateFor: { list: ListingView[]; key: string } | null = null;
watch([listings, baseRateKey], () => {
  if (rateFor && rateFor.list === listings.value && rateFor.key === baseRateKey.value) return;
  rateFor = { list: listings.value, key: baseRateKey.value };
  updateRentRate(listings.value, state.value?.baseRate ?? null, isRoomStay);
}, { immediate: true });

const refreshData = createRevisionRefresh(async () => {
  const results = await Promise.allSettled([
    refreshListings().then(() => true), loadNotices(), loadAuctionResults(), loadHouseTrades(), reloadMarket(), reloadZones(),
  ]);
  if (results.some((result) => result.status === 'rejected' || !result.value)) throw new Error('저장된 자료를 모두 불러오지 못했습니다.');
});

// 조회 중에는 저장이 확인된 매물 변화분만 받는다. 진행 상태 폴링은 이 응답을 기다리지 않는다.
const LIVE_LISTINGS_INTERVAL_MS = 4000;
let lastLiveListingsRequestAt = -Infinity;
let loadedLiveListingsRevision: string | null = null;

function refreshLiveListings(progress: NonNullable<AppState['running']>) {
  if (!progress.listingRevision || listingsLoading.value > 0) return;
  const revision = `${progress.runId}:${progress.listingRevision}`;
  const now = Date.now();
  if (revision === loadedLiveListingsRevision || now - lastLiveListingsRequestAt < LIVE_LISTINGS_INTERVAL_MS) return;
  lastLiveListingsRequestAt = now;
  void refreshListings().then(() => {
    loadedLiveListingsRevision = revision;
  }).catch(() => {
    // 실패한 변화분은 다음 폴링에서 다시 시도한다.
  });
}

let timer: number | undefined;
function schedule() {
  window.clearTimeout(timer);
  timer = window.setTimeout(poll, running.value ? 1000 : 10000);
}
async function poll() {
  const wasRunning = !!running.value;
  try {
    await refreshState();
    const progress = running.value;
    if (progress) refreshLiveListings(progress);
    else if (state.value) {
      // 확장 응답의 저장과 폴링 사이에 끝난 조회도 자료 버전으로 확인한다.
      const retryMarket = tab.value === 'market' && (!market.value || !!marketLoadError.value);
      if (await refreshData(state.value.dataRevision, wasRunning || !!connectionError.value || retryMarket || zonesNeedReload())) runsKey.value += 1;
    }
    connectionError.value = null;
  } catch {
    connectionError.value = '대시보드 프로그램에 연결할 수 없습니다. 프로그램이 켜져 있는지 확인해 주세요. 연결되면 이 문구는 사라집니다.';
  }
  schedule();
}

/** 노선 탭에서 고른 노선과 역 반경을 바꾼다(line null이면 고르지 않음). */
async function setLineView(line: string | null, radiusM: number) {
  error.value = null;
  try {
    await api.setLineView(line, radiusM);
    await refreshState();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

/** 노선 탭 '이 노선 조회하기' */
async function startLineRun(line: string, radiusM: number) {
  error.value = null;
  try {
    await api.startLineRun(visibleMode.value, line, radiusM);
    await refreshState();
    showLog.value = false;
    schedule();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

const runPreview = ref<{
  scope?: RunScope;
  title: string;
  data: RunPreview | null;
  deselectedSources: SourceId[];
  includeNotices: boolean;
  commonLimits: CollectionPriceLimits | null;
  loading: boolean;
  starting: boolean;
  error: string | null;
  opener: HTMLElement | null;
} | null>(null);
const selectedRunSources = computed(() => {
  const dialog = runPreview.value;
  return dialog?.data?.sites.filter(site => !dialog.deselectedSources.includes(site.source)).map(site => site.source) ?? [];
});
const runCommonPriceSites = computed(() => {
  const selected = selectedRunSources.value;
  return runPreview.value?.data?.sites.filter(site => site.supportsPriceLimits && selected.includes(site.source)).map(site => site.source) ?? [];
});

function openRunPreview(scope?: RunScope) {
  if (runPreview.value || running.value) return;
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  runMenu.value = false;
  error.value = null;
  const title = RUN_SCOPES.find(item => item.id === scope)?.label ?? '전체 조회';
  runPreview.value = { scope, title, data: null, ...loadRunTargetPreferences(scope), commonLimits: loadCommonCollectionPrices(), loading: false, starting: false, error: null, opener };
  void loadRunPreview();
}

async function loadRunPreview() {
  const dialog = runPreview.value;
  if (!dialog || dialog.loading || dialog.starting) return;
  dialog.loading = true;
  dialog.error = null;
  try {
    dialog.data = await api.runPreview(dialog.scope);
  } catch (e) {
    dialog.error = e instanceof Error ? e.message : String(e);
  } finally {
    dialog.loading = false;
  }
}

function closeRunPreview() {
  const dialog = runPreview.value;
  if (!dialog || dialog.starting) return;
  runPreview.value = null;
  void nextTick(() => {
    const target = dialog.opener?.isConnected ? dialog.opener : runMenuEl.value?.querySelector<HTMLButtonElement>('.run-more');
    target?.focus();
  });
}

function toggleRunSource(source: SourceId, selected: boolean) {
  const dialog = runPreview.value;
  if (!dialog || dialog.starting) return;
  if (selected) dialog.deselectedSources = dialog.deselectedSources.filter(id => id !== source);
  else if (!dialog.deselectedSources.includes(source)) dialog.deselectedSources.push(source);
  saveRunTargetPreferences(dialog.scope, dialog);
}

function toggleRunNotices(selected: boolean) {
  const dialog = runPreview.value;
  if (!dialog || dialog.starting) return;
  dialog.includeNotices = selected;
  saveRunTargetPreferences(dialog.scope, dialog);
}

function toggleAllRunTargets(selected: boolean) {
  const dialog = runPreview.value;
  if (!dialog?.data || dialog.starting) return;
  const shownSources = new Set(dialog.data.sites.map(site => site.source));
  const hiddenDeselections = dialog.deselectedSources.filter(source => !shownSources.has(source));
  dialog.deselectedSources = selected ? hiddenDeselections : [...hiddenDeselections, ...shownSources];
  if (dialog.data.noticeCount > 0) dialog.includeNotices = selected;
  saveRunTargetPreferences(dialog.scope, dialog);
}

function changeRunCommonPrice(limits: CollectionPriceLimits | null) {
  const dialog = runPreview.value;
  if (dialog && !dialog.starting) dialog.commonLimits = limits;
}

async function confirmRunPreview() {
  const dialog = runPreview.value;
  if (!dialog?.data || dialog.loading || dialog.starting || dialog.error) return;
  const selectedSources = selectedRunSources.value;
  if (!selectedSources.length && !(dialog.includeNotices && dialog.data.noticeCount > 0)) return;
  const canUseCommon = runCommonPriceSites.value.length > 0;
  const common = canUseCommon ? commonPricesForRun(dialog.commonLimits, dialog.data.rentalOnly) : null;
  dialog.starting = true;
  try {
    await api.startRun(visibleMode.value, dialog.scope, {
      priceLimitsToken: dialog.data.priceLimitsToken, common, selectedSources, includeNotices: dialog.includeNotices,
      commonPriceSites: runCommonPriceSites.value,
    });
  } catch (e) {
    dialog.data = null;
    dialog.error = e instanceof Error ? e.message : String(e);
    dialog.starting = false;
    return;
  }
  if (canUseCommon) saveCommonCollectionPrices(dialog.commonLimits);
  runPreview.value = null;
  showLog.value = false;
  try {
    await refreshState();
  } catch {
    connectionError.value = '조회 시작 후 진행 상태를 불러오지 못했습니다.';
  } finally {
    schedule();
  }
}

async function stopRun() {
  try {
    await api.stopRun();
    await refreshState();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

/**
 * 버림이 바뀐 매물 x 둘레의 '버림한 매물과 비슷' 배지를 다시 낸다(서버 buildListingViews와 같은 규칙).
 * 바뀔 수 있는 것은 x 자신과 x와 비슷한 매물뿐이라 그것만 다시 본다.
 */
function updateSimilar(all: ListingView[], x: ListingView): string[] {
  let discarded: ListingView[] | null = null;
  const touched: string[] = [];
  for (const l of all) {
    if (l !== x && !looksSimilar(l, x)) continue;
    discarded ??= all.filter((d) => d.verdict === 'discard');
    l.similarToDiscarded = !l.verdict && discarded.some((d) => d.id !== l.id && looksSimilar(l, d));
    touched.push(l.id);
  }
  return touched;
}

/**
 * 관심, 별로, 버림을 남기거나 푼다(verdict null). 남기면 '봤음'도 된다.
 * '봤음'처럼 화면에 먼저 반영하고, 서버 자료가 이것 말고 바뀐 게 없으면 수만 건짜리 매물 목록을 다시 받지 않는다
 * (예전에는 누를 때마다 목록 전체를 바로 한 번, 다음 폴링에서 또 한 번 받아 몇 초씩 멈췄다). 저장하지 못하면 되돌리고 알린다.
 */
async function setVerdict(input: ListingView, verdict: Verdict | null) {
  const l = toRaw(input);
  const before = { verdict: l.verdict, verdictReason: l.verdictReason, relistedOf: l.relistedOf, isNew: l.isNew,
    priceChange: l.priceChange, latestPriceChange: l.latestPriceChange, seenAt: l.seenAt ?? null };
  // 서버는 사용자가 남긴 표시에 이유를 두지 않는다(재등록이라 숨김 같은 이유는 사라진다).
  Object.assign(l, { verdict, verdictReason: null, relistedOf: null });
  acknowledgeListing(l, new Date().toISOString());
  touchMarks([l.id, ...updateSimilar(listings.value, l)]);
  triggerRef(listings);
  try {
    const r = await api.setVerdict(l.id, verdict);
    refreshData.advance(r.before, r.after);
  } catch (e) {
    Object.assign(l, before);
    touchMarks([l.id, ...updateSimilar(listings.value, l)]);
    triggerRef(listings);
    error.value = `관심, 별로, 버림 표시를 저장하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`;
  }
  // 상태의 숫자(확인하지 않은 변화 수 등)만 새로 받는다. 매물 목록은 받지 않는다.
  void refreshState().catch(() => {});
}

/** 법원경매 창을 여는 중과 결과 알림(화면 아래에 잠깐 뜸) */
const courtNote = ref<{ text: string; ok: boolean } | null>(null);
let courtNoteTimer: number | undefined;

/** 법원경매는 물건을 주소로 열 수 없어서, 프로그램이 띄운 크롬 창에서 법원과 사건번호로 찾아 상세를 연다. */
async function openCourt(l: ListingView) {
  window.clearTimeout(courtNoteTimer);
  courtNote.value = { text: '법원경매 창에서 여는 중…', ok: true };
  try {
    await api.openCourt(l.id);
    courtNote.value = { text: '법원경매 창에 열었습니다', ok: true };
    courtNoteTimer = window.setTimeout(() => (courtNote.value = null), 4000);
  } catch (e) {
    courtNote.value = { text: e instanceof Error ? e.message : String(e), ok: false };
    courtNoteTimer = window.setTimeout(() => (courtNote.value = null), 12000);
  }
}

async function openOriginal(l: ListingView) {
  if (l.source === 'courtauction') void openCourt(l);
  else window.open(originalUrl(l), '_blank', 'noopener');
  await saveSeen([l]);
}

function acknowledgeListing(l: ListingView, at: string) {
  l.seenAt = at;
  l.isNew = false;
  if (l.priceChange) l.latestPriceChange = l.priceChange;
  l.priceChange = null;
}

/**
 * 눌러 본 매물을 '봤음'으로 남기고 신규와 가격 변동 표시를 끈다(지도 표시, 카드, 원본 열기).
 * 화면에 먼저 반영하고, 서버 자료가 이것 말고 바뀐 게 없으면 수만 건짜리 매물 목록을 다시 받지 않는다.
 */
async function saveSeen(items: ListingView[]) {
  const todo = items.filter((l) => !l.seenAt || hasNews(l));
  if (!todo.length) return;
  const at = new Date().toISOString();
  for (const l of todo) acknowledgeListing(l, at);
  triggerRef(listings);
  touchMarks(todo.map((l) => l.id));
  try {
    const r = await api.seen(todo.map((l) => l.id));
    refreshData.advance(r.before, r.after);
  } catch {
    // 저장하지 못했으면 다음 새로고침 때 서버에 남은 상태로 돌아간다. 서버에서는 이 매물이 그대로라 변화분에 오지 않으므로 그때는 전체를 받는다.
    listingsSync.forget();
  }
}

/** '📞 문의함'을 남기거나 푼다(카드와 지도 창의 단추). 남기면 '봤음'도 된다. 저장하지 못하면 되돌리고 알린다. */
async function setContacted(l: ListingView, on: boolean) {
  const before = { contactedAt: l.contactedAt ?? null, seenAt: l.seenAt ?? null, isNew: l.isNew,
    priceChange: l.priceChange, latestPriceChange: l.latestPriceChange };
  const at = new Date().toISOString();
  l.contactedAt = on ? (l.contactedAt ?? at) : null;
  if (on) acknowledgeListing(l, at);
  triggerRef(listings);
  touchMarks([l.id]);
  try {
    const r = await api.contact(l.id, on);
    refreshData.advance(r.before, r.after);
  } catch (e) {
    Object.assign(l, before);
    triggerRef(listings);
    touchMarks([l.id]);
    error.value = `문의함 표시를 저장하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`;
  }
}
/** 매물 메모를 남기거나 고친다(빈 글이면 지움). 남기면 '봤음'도 된다. 저장하지 못하면 되돌리고 알린다. */
async function saveNote(l: ListingView, text: string) {
  const note = text.trim().slice(0, NOTE_MAX) || null;
  if (note === (l.note ?? null)) return;
  const before = { note: l.note ?? null, noteAt: l.noteAt ?? null, seenAt: l.seenAt ?? null, isNew: l.isNew,
    priceChange: l.priceChange, latestPriceChange: l.latestPriceChange };
  const at = new Date().toISOString();
  l.note = note;
  l.noteAt = note ? at : null;
  if (note) acknowledgeListing(l, at);
  triggerRef(listings);
  touchMarks([l.id]);
  try {
    const r = await api.note(l.id, note ?? '');
    refreshData.advance(r.before, r.after);
  } catch (e) {
    Object.assign(l, before);
    triggerRef(listings);
    touchMarks([l.id]);
    error.value = `메모를 저장하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`;
  }
}
onMarks({ seen: (items) => void saveSeen(items), contact: (l, on) => void setContacted(l, on), note: (l, text) => void saveNote(l, text) });

/** 지도에서 역을 누르면 그 역 지역을 켜고 끈다(없는 역이면 1km로 만들어 켬). */
async function toggleStation(s: CatalogStation) {
  if (!state.value) return;
  error.value = null;
  try {
    await toggleStationArea(state.value.areas, s);
    await refreshState();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

/** 지도에서 찍은 지역의 가운데 표시를 누르면 그 지역을 끈다. */
async function turnOffArea(a: Area) {
  if (!state.value) return;
  error.value = null;
  try {
    await setAreaEnabled(state.value.areas, a, false);
    await refreshState();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

/** 왼쪽 필터 칸 전체를 숨긴다(지도와 목록을 넓게). 숨긴 상태는 다음에 열어도 그대로. */
const filtersHidden = ref(localStorage.getItem('hnw-filters-hidden') === 'true');
watch(filtersHidden, (v) => localStorage.setItem('hnw-filters-hidden', String(v)));

// ---------- 크롬 확장 ----------
// 웹 페이지는 창을 여러 개 한꺼번에 열 수 없어서(팝업 차단), 크롬 확장이 대시보드 안에 넣는 작은 스크립트(extension/dashboard.js)에 부탁한다.
// 머리말의 '한 번에 열기'는 순차 조회(지금의 '네이버 조회')와 겹쳐서 뺐고, 노선 탭의 '이 역 사이트 열기'만 openAll을 쓴다.
const ext = ref<{ version: string; sites: string[]; browse?: boolean; browseError?: string } | null>(null);
const browseOpen = ref(false);
async function manageAreas() {
  tab.value = 'areas';
  moreMenu.value = false;
  await nextTick();
  document.getElementById('area-settings')?.scrollIntoView({ block: 'start' });
  document.getElementById('area-search')?.focus({ preventScroll: true });
}
async function backToBrowse() {
  browseOpen.value = true;
  await nextTick();
  document.getElementById('browse-queue')?.scrollIntoView({ block: 'start' });
  document.getElementById('browse-title')?.focus({ preventScroll: true });
}
function selectManagementTab(next: Tab) {
  moreMenu.value = false;
  if (next === 'areas') void manageAreas();
  else tab.value = next;
}
const openNote = ref<{ text: string; ok: boolean } | null>(null);
let openNoteTimer: number | undefined;
let openWait: number | undefined;

function showOpenNote(text: string, ok: boolean) {
  openNote.value = { text, ok };
  window.clearTimeout(openNoteTimer);
  openNoteTimer = window.setTimeout(() => (openNote.value = null), ok ? 6000 : 15000);
}

function onExtMessage(e: MessageEvent) {
  if (e.source !== window || e.origin !== location.origin || e.data?.source !== 'hnw-extension') return;
  if (e.data.type === 'hello') ext.value = { version: String(e.data.version), sites: Array.isArray(e.data.sites) ? e.data.sites : [], browse: e.data.browse === true, browseError: typeof e.data.browseError === 'string' ? e.data.browseError : undefined };
  if (e.data.type === 'opened') {
    window.clearTimeout(openWait);
    showOpenNote(e.data.ok ? `새 창에 ${e.data.names.length}곳을 열었습니다.` : String(e.data.error), !!e.data.ok);
  }
}

/** 크롬 확장으로 사이트를 한 번에 연다. area를 주면 그 자리(노선 탭의 역), 아니면 '열 지역'에서 고른 지역 가운데로 연다. */
function openAll(e?: MouseEvent, area?: Area) {
  // 누른 뒤 Enter로 매물을 열 때 이 버튼이 다시 눌리지 않게
  (e?.currentTarget as HTMLElement | undefined)?.blur();
  if (!ext.value) {
    showOpenNote('크롬 확장과 연결되지 않아 한 번에 열 수 없습니다. 확장(0.7.0 이상)이 깔린 크롬에서 이 페이지를 새로고침해 주세요.', false);
    return;
  }
  const a = area ?? linkArea.value;
  window.postMessage({ source: 'hnw-dashboard', type: 'open-sites', area: a ? { name: a.name, lat: a.lat, lng: a.lng, radiusM: a.radiusM, ...(a.region ? { region: a.region } : {}) } : null }, location.origin);
  window.clearTimeout(openWait);
  openWait = window.setTimeout(() => showOpenNote('크롬 확장이 답하지 않습니다. 이 페이지를 새로고침한 뒤 다시 눌러 주세요.', false), 4000);
}

/** '조회하기' 옆 ▾ 메뉴(탭 하나만 조회)와 더보기 메뉴. 바깥을 누르거나 Esc로 닫는다. */
const runMenu = ref(false);
const runMenuEl = ref<HTMLElement | null>(null);
const moreMenu = ref(false);
const moreMenuEl = ref<HTMLElement | null>(null);
watch(tab, () => { moreMenu.value = false; runMenu.value = false; });
function onDocClick(e: MouseEvent) {
  if (runMenu.value && runMenuEl.value && !runMenuEl.value.contains(e.target as Node)) runMenu.value = false;
  if (moreMenu.value && moreMenuEl.value && !moreMenuEl.value.contains(e.target as Node)) moreMenu.value = false;
}

/** 공고 탭 이름(탭 하나만 조회 메뉴의 설명) */
const SECTION_NAME: Record<NoticeSection, string> = { rent: '임대 공고', trust: '신탁 공매 공고', subscription: '청약 공고', shop: 'LH 상가 공고', land: 'LH 토지 공고' };
/** 탭 하나만 조회 메뉴: 범위마다 도는 곳(what), 마우스 설명(공고를 받는 곳 전부), 지금 보는 탭인지. 시세 통계는 탭의 '지금 받기'와 같다. */
const runScopes = computed(() => [
  // 사이트별 조회 범위는 사이트별 화면에서 시작한다.
  ...RUN_SCOPES.filter((s) => s.tabs.length).map((s) => {
    const noticeNames = [...new Set(s.sections.flatMap((sec) => noticeSourcesOf(sec)).map((id) => NOTICE_SHORT[id]))];
    return {
      id: s.id as RunScope | 'market',
      label: s.label,
      // 공고만 받는 범위는 받는 곳을, 매물 사이트도 도는 범위는 사이트와 공고 종류를 적는다(신탁사 이름은 마우스 설명에)
      what: s.sources.length ? [...s.sources.map((id) => SOURCE_LABEL[id]), ...s.sections.map((sec) => SECTION_NAME[sec])].join(', ') : noticeNames.join(', '),
      title: s.sources.length && noticeNames.length ? `공고를 받는 곳: ${noticeNames.join(', ')}` : '',
      here: s.tabs.includes(tab.value),
    };
  }),
  { id: 'market' as const, label: '시세 통계', what: 'KB 지수, 국토부 아파트 실거래', title: '시세 통계 탭의 \'지금 받기\'와 같습니다', here: tab.value === 'market' },
]);
/** ▾ 메뉴의 빠른 조회(전월세만): 도는 사이트(첫 줄)와 건너뛰는 것(둘째 줄) */
const quickScopes = RUN_SCOPES.filter((s) => s.quick).map((s) => ({
  id: s.id,
  label: s.label,
  what: s.sources.map((id) => SOURCE_LABEL[id]).join(', '),
  skip: '고시원, 경매, 공고는 건너뜀',
}));
/** '조회하기'(전부 조회)가 도는 곳: 매물 사이트(시작 순서)와 공고 곳 */
const runAllSites = RUN_ALL_SOURCES.map((id) => SOURCE_LABEL[id]).join(', ');
const runAllNotices = [...new Set(Object.values(NOTICE_SHORT))];
const runAllTitle =
  `매물 사이트 ${RUN_ALL_SOURCES.length}곳을 ${RUN_PARALLEL_SITES}곳씩 동시에 돕니다: ${runAllSites}\n` +
  `그다음 실거래와 시세 자료(받을 때가 된 것만), 공고 ${runAllNotices.length}곳을 받습니다.\n` +
  '네이버는 크롬 확장이 모읍니다.';
/** 조회 중 사이트 상태 이름 */
const SITE_STATE: Record<RunSiteProgress['status'], string> = { waiting: '대기', running: '도는 중', done: '끝', error: '실패', skipped: '안 돎' };
/** 끝까지 돌았지만 일부를 못 본 사이트는 '실패'가 아니라 '일부 빠짐'(주황)으로 보인다 */
const sitePartial = (s: RunSiteProgress) => s.status === 'error' && isPartialMiss(s.message);
function runScope(id: RunScope | 'market') {
  if (id === 'market') {
    runMenu.value = false;
    void fetchMarket();
  } else openRunPreview(id);
}

/** 마지막 조회에서 실패한 사이트(사용자가 중단한 것과 일부만 못 본 것은 빼고, 일부 빠짐은 사이트별 탭과 조회 기록에 주황으로 남는다) */
const failedSources = computed(() => (state.value?.lastRun?.summary?.sources ?? []).filter(isRunFailure));
/** 더보기 버튼과 그 안의 '조회 기록'에 빨간 점을 붙일지: 마지막 조회가 오류로 끝났거나 실패한 사이트가 있을 때 */
const runIssue = computed(() => failedSources.value.length > 0 || state.value?.lastRun?.status === 'error');
const failedTitle = computed(() =>
  [state.value?.lastRun?.status === 'error' ? state.value.lastRun.error : null, ...failedSources.value.map((s) => `${SOURCE_LABEL[s.source]}: ${s.error ?? '실패'}`)]
    .filter(Boolean)
    .join('\n'),
);

function scrollToSelected() {
  void nextTick(() => document.querySelector('.card.selected')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
}

function onKey(e: KeyboardEvent) {
  const tag = (e.target as HTMLElement | null)?.tagName;
  // 설명 모달(InfoModal)이 떠 있으면 뒤 목록의 단축키(x 버림, s 관심 등)를 쓰지 않는다. Esc는 모달이 알아서 닫는다.
  if (document.querySelector('dialog[open]')) return;
  if (browseOpen.value) {
    // 모달이 떠 있으면 Esc로 닫기만 하고, 뒤 목록의 단축키는 쓰지 않는다.
    if (e.key === 'Escape') browseOpen.value = false;
    return;
  }
  if (e.key === 'Escape' && moreMenu.value) {
    moreMenu.value = false;
    moreMenuEl.value?.querySelector('button')?.focus();
    return;
  }
  if (e.key === 'Escape' && runMenu.value) {
    runMenu.value = false;
    return;
  }
  if (moreMenu.value || runMenu.value) return;
  const isRadio = tag === 'INPUT' && (e.target as HTMLInputElement).type === 'radio';
  if (isRadio && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Enter', 'Home', 'End'].includes(e.key)) return;
  if ((tag === 'INPUT' && !isRadio) || tag === 'SELECT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return;
  if ((tag === 'BUTTON' || tag === 'A') && (e.key === 'Enter' || e.key === ' ')) return;
  if (e.key === 'f') {
    filtersHidden.value = !filtersHidden.value;
    e.preventDefault();
    return;
  }
  // 숫자 키: 매물 탭에서는 거래 유형(1 월세, 2 전세 …), 고시원과 쉐어 탭에서는 종류, 목록 탭에서는 사이트(1 모든 사이트, 2 네이버 …).
  if (/^[1-9]$/.test(e.key)) {
    if (tab.value === 'overview') overview.value?.pickDeal(Number(e.key) - 1);
    else if (tab.value === 'rooms') roomsView.value?.pickType(Number(e.key) - 1);
    else if (usesSiteTabs.value) {
      const siteTab = siteTabs.value[Number(e.key) - 1];
      if (siteTab) site.value = siteTab.id;
    }
    e.preventDefault();
    return;
  }
  const list = currentList.value;
  if (!list.length) return;
  selected.value = Math.min(selected.value, list.length - 1);
  const item = list[selected.value];
  if (e.key === 'ArrowDown' || e.key === 'j') {
    selected.value = Math.min(selected.value + 1, list.length - 1);
    chosenId.value = list[selected.value]?.id ?? null;
    scrollToSelected();
  } else if (e.key === 'ArrowUp' || e.key === 'k') {
    selected.value = Math.max(selected.value - 1, 0);
    chosenId.value = list[selected.value]?.id ?? null;
    scrollToSelected();
  } else if (e.key === 'x') {
    void setVerdict(item, item.verdict === 'discard' ? null : 'discard');
  } else if (e.key === 's') {
    void setVerdict(item, item.verdict === 'star' ? null : 'star');
  } else if (e.key === 'b') {
    void setVerdict(item, item.verdict === 'meh' ? null : 'meh');
  } else if (e.key === 'Enter' || e.key === 'o') {
    void openOriginal(item);
  } else return;
  e.preventDefault();
}

onMounted(async () => {
  if (headerEl.value) {
    headerObserver = new ResizeObserver(() => {
      headerHeight.value = Math.ceil(headerEl.value?.getBoundingClientRect().height ?? 80);
    });
    headerObserver.observe(headerEl.value);
  }
  // 확장 신호는 자료를 받기 전에 듣는다. 막 켠 서버가 느리게 답하면 자료가 다 올 때까지 확장을 못 알아보기 때문이다.
  window.addEventListener('message', onExtMessage);
  window.postMessage({ source: 'hnw-dashboard', type: 'ping' }, location.origin);
  try {
    await refreshState();
    if (state.value) await refreshData(state.value.dataRevision);
    if (state.value && state.value.autoCheck.visible !== visibleMode.value) void api.setAutoCheck({ visible: visibleMode.value }).catch(() => {});
  } catch {
    connectionError.value = '대시보드 프로그램에 연결할 수 없습니다. 프로그램이 켜져 있는지 확인해 주세요. 연결되면 이 문구는 사라집니다.';
  }
  schedule();
  window.addEventListener('keydown', onKey);
  document.addEventListener('click', onDocClick);
});
onBeforeUnmount(() => {
  headerObserver?.disconnect();
  document.removeEventListener('click', onDocClick);
  window.removeEventListener('message', onExtMessage);
  window.clearTimeout(timer);
  window.removeEventListener('keydown', onKey);
});

/** 보기 탭. count는 탭 옆 숫자, news는 '신규 N' 표시. main은 앞쪽 큰 탭, 나머지는 오른쪽 작은 탭. */
const tabs = computed<{ id: Tab; label: string; count: number | null; news?: number; near?: number; title?: string; main?: boolean; issue?: boolean }[]>(() => [
  { id: 'overview', label: '매물', count: null, news: homeNews.value, title: '매매와 전월세', main: true },
  {
    id: 'auction', label: '경매', count: auctionsOfTab.value.length,
    news: auctionsOfTab.value.filter(hasNews).length + [...trustNotices.value, ...lhByKind.value.shop].filter((n) => n.isNew).length,
    title: '법원경매와 온비드의 주거와 상가, 신탁 공매 공고', main: true,
  },
  {
    id: 'plot', label: '집터', count: plotKinds.value.house.count + plotKinds.value.land.count,
    news: plotKinds.value.house.news + plotKinds.value.land.news,
    title: '집을 지을 땅이나 헐고 지을 헌 집: 단독주택과 토지의 경매, 매매 매물, 실거래, LH 토지 공고', main: true,
  },
  {
    id: 'apt', label: '서울 아파트', count: aptAll.value.length, news: aptAll.value.filter(hasNews).length,
    title: '고른 서울 구의 아파트 경매, 공매, 매매(회사와 멀어도). 세대수와 살 때 붙는 조건(실거주, 대출, 양도세)', main: true,
  },
  { id: 'line', label: '노선', count: null, title: '지하철 노선을 따라 역마다 매매와 전월세 매물 수와 중간값(켜진 지역은 그대로)' },
  {
    id: 'market', label: '시세 통계', count: null, title: '오르는 때와 내리는 때(KB 지수, 매수우위지수, 실거래 거래량), 구별 급지와 평당가',
  },
  {
    id: 'subs', label: '청약', count: subNotices.value.filter((n) => !isPastNotice(n)).length, news: subNotices.value.filter((n) => n.isNew).length,
    title: '서울 청약(분양) 공고: 접수 예정과 접수중', main: true,
  },
  {
    id: 'rooms', label: '고시원과 쉐어', count: rooms.value.length, news: rooms.value.filter(hasNews).length,
    title: '고방의 고시원, 원룸텔, 쉐어하우스, 코리빙과 기업형 코리빙',
  },
  {
    id: 'notices', label: '임대 공고', count: rentShown.value.filter((n) => n.current).length, news: rentShown.value.filter((n) => n.isNew).length,
    near: rentShown.value.filter((n) => n.current && nearReason(n, state.value?.gus ?? [], state.value?.nearNames ?? [])).length,
    title: 'SH, LH, 고방 등의 청년과 공공 임대 모집 공고', main: true,
  },
  { id: 'support', label: '지원 제도', count: null, title: '전세 대출, 전세보증금 반환보증, 월세 지원 같은 국가와 서울시 제도', main: true },
  { id: 'fraud', label: '사기 사례', count: null, title: '부동산 사기 수법과 계약 위험을 보여 주는 판례, 계약 전에 확인할 서류' },
  { id: 'checklist', label: '체크리스트', count: null, title: '집을 볼 때 확인할 하자와 계약 전에 확인할 것(전세, 월세, 매매, 경매마다)' },
  { id: 'sites', label: '사이트별', count: null, title: '사이트마다 모은 매물 수, 마지막으로 받은 때, 사이트 화면에 있던 수와 받은 수, 조회 기록', main: true },
  { id: 'marked', label: '관심, 별로, 버림', count: markedCounts.value.star + markedCounts.value.meh + markedCounts.value.discard, title: '관심, 별로, 버림으로 표시한 매물' },
  { id: 'runs', label: '조회 기록', count: null, issue: runIssue.value, title: runIssue.value ? '마지막 조회에 실패한 사이트가 있습니다. 빨간 점이 붙은 줄을 보세요.' : undefined },
  { id: 'areas', label: '지역', count: null },
  { id: 'alerts', label: '설정', count: null, title: '조회 방식과 조회가 끝나면 띄울 알림' },
]);
const mainTabs = computed(() => tabs.value.filter((t) => t.main));
const moreTabs = computed(() => tabs.value.filter((t) => !t.main));

/**
 * 탭마다 필터 칸에서 안 쓰는 칸(흐리게 보임). 'all'은 필터를 안 쓰는 탭이라 모든 칸이 흐리다(칸은 그 자리에 그대로 있다).
 * 서울 아파트 탭은 회사 근처 조건이 맞지 않아 탭 안에 필터(종류, 구, 세대수, 가격)를 따로 둔다.
 * 경매 탭은 거래 유형을 안 보고, 상가는 지역과 검색어만 본다. 집터 탭은 단독이면 경매 탭 주거와 같고 토지는 상가와 같다.
 * 고시원과 쉐어는 거래 유형과 매물 유형, 임대 공고는 '지역 반경 안만'만 본다.
 */
const filterUse = computed<string[] | 'all'>(() => {
  switch (tab.value) {
    case 'marked':
    case 'subs':
    case 'apt':
    case 'market':
    case 'support':
    case 'fraud':
    case 'checklist':
    case 'runs':
    case 'sites':
    case 'areas':
    case 'alerts':
      return 'all';
    case 'auction':
      return auctionKind.value === 'home' ? ['deal'] : ['deal', 'kind', 'price', 'home'];
    case 'plot':
      return plotKind.value === 'house' ? ['deal'] : ['deal', 'kind', 'price', 'home'];
    case 'rooms':
      return ['deal', 'kind'];
    case 'notices':
      return ['deal', 'kind', 'price', 'home', 'text'];
    case 'line':
      return ['area'];
    default:
      return [];
  }
});

</script>

<template>
  <div class="app-frame" :style="{ '--app-header-height': `${headerHeight}px` }">
  <header ref="headerEl" class="top">
    <div class="brand">
      <h1>회사근처 내집마련</h1>
      <span class="muted areas-line">{{ primaryAreas(areas).map((a) => a.region ? `${a.name} ${a.region.kind === 'gu' ? '전체' : '법정동'}` : `${a.name} ${radiusText(a.radiusM)}`).join(', ') || '켜진 지역 없음' }}</span>
    </div>
    <nav class="tabs" aria-label="주요 메뉴">
      <button
        v-for="t in mainTabs" :key="t.id" class="tab" :class="{ on: tab === t.id }"
        :aria-current="tab === t.id ? 'page' : undefined"
        :title="[t.title, t.news ? `신규 ${t.news}건` : '', t.near ? `근처 공고 ${t.near}건` : ''].filter(Boolean).join('\n')"
        @click="tab = t.id"
      >
        {{ t.label }}<span v-if="t.count !== null" class="count num">{{ t.count }}</span>
        <span v-if="t.news" class="nav-dot" :aria-label="`신규 ${t.news}건`"></span>
      </button>
    </nav>
    <div class="controls">
      <button v-if="filtersHidden && tab !== 'areas'" class="show-filters" title="필터 칸 열기 (F)" @click="filtersHidden = false">필터 열기</button>
      <button
        v-if="state?.autoCheck.missed && !running" class="btn btn-sm missed"
        title="마지막 자동 확인 시각에 대시보드가 꺼져 있었고 그 뒤로 조회하지 않았습니다" @click="openRunPreview()"
      >자동 확인 놓침, 지금 확인</button>
      <button class="btn" :aria-expanded="browseOpen" aria-controls="browse-queue" title="크롬 확장으로 고른 구나 동의 네이버 매물 목록을 차례로 받고 수집 결과를 확인합니다" @click="browseOpen = !browseOpen">네이버 조회</button>
      <div ref="runMenuEl" class="runall">
        <button class="btn btn-primary run run-main" :disabled="!!running" :title="runAllTitle" aria-haspopup="dialog" @click="openRunPreview()">
          {{ running ? '조회 중…' : '조회하기' }}
        </button>
        <button
          class="btn btn-primary run-more" :disabled="!!running" :aria-expanded="runMenu" aria-haspopup="true" aria-label="탭 하나만 조회"
          title="탭 하나만 조회" @click="runMenu = !runMenu"
        >▾</button>
        <div v-if="runMenu" class="open-menu run-menu">
          <span class="menu-label">전부 조회</span>
          <button class="run-scope" :title="runAllTitle" @click="openRunPreview()">
            <span class="run-scope-name">조회하기</span>
            <span class="run-scope-what">{{ runAllSites }} ({{ RUN_PARALLEL_SITES }}곳씩 동시에), 공고 {{ runAllNotices.length }}곳</span>
          </button>
          <template v-if="quickScopes.length">
            <span class="menu-label">빠른 조회</span>
            <button v-for="s in quickScopes" :key="s.id" class="run-scope" @click="runScope(s.id)">
              <span class="run-scope-name">{{ s.label }}</span>
              <span class="run-scope-what">{{ s.what }}</span>
              <span class="run-scope-what">{{ s.skip }}</span>
            </button>
          </template>
          <span class="menu-label" title="크롬 확장이 모으는 네이버는 머리말의 '네이버 조회'로 돕니다.">탭 하나만 조회</span>
          <button v-for="s in runScopes" :key="s.id" class="run-scope" :class="{ here: s.here }" :title="s.title || undefined" @click="runScope(s.id)">
            <span class="run-scope-name">{{ s.label }}<span v-if="s.here" class="here-chip">지금 탭</span></span>
            <span class="run-scope-what">{{ s.what }}</span>
          </button>
        </div>
      </div>
      <div ref="moreMenuEl" class="more-menu">
        <button class="more-trigger" :class="{ on: moreTabs.some((t) => t.id === tab) }" :aria-expanded="moreMenu" aria-controls="management-menu" @click="moreMenu = !moreMenu">
          {{ moreTabs.find((t) => t.id === tab)?.label ?? '더보기' }}
          <span v-if="runIssue" class="issue-dot" role="img" aria-label="조회 실패 있음"></span>
          <span aria-hidden="true">▾</span>
        </button>
        <div v-if="moreMenu" id="management-menu" class="management-menu">
          <nav aria-label="관리 메뉴">
            <button v-for="t in moreTabs" :key="t.id" :aria-current="tab === t.id ? 'page' : undefined" :title="t.title" @click="selectManagementTab(t.id)">
              <span class="menu-name">{{ t.label }}<span v-if="t.issue" class="issue-dot" role="img" aria-label="실패 있음"></span></span><span v-if="t.count" class="muted num">{{ t.count }}</span>
            </button>
          </nav>
          <div v-if="state" class="when">
            <span v-if="state.lastRun">
              마지막 조회 {{ dateTime(state.lastRun.finishedAt ?? state.lastRun.startedAt) }}<template v-if="state.lastRun.scope"> ({{ RUN_SCOPES.find((s) => s.id === state!.lastRun!.scope)?.label ?? (state.lastRun.scope === 'naver' ? '네이버 시험 조회' : state.lastRun.scope) }})</template><template v-if="state.lastRun.status === 'stopped'"> 중단</template>
              <button v-if="runIssue" class="linkish err" :title="failedTitle" @click="tab = 'sites'; moreMenu = false">실패 {{ failedSources.length || '' }}곳</button>
            </span>
            <button class="linkish" title="자동 확인 요일과 시각, 창 띄우기는 설정에서 바꿉니다" @click="tab = 'alerts'; moreMenu = false">{{ autoCheckText }}</button>
          </div>
        </div>
      </div>
    </div>
  </header>

  <div v-if="listingsLoading || !listingsLoaded" class="loading-bar" role="status" aria-live="polite">
    <div class="loading-track" aria-hidden="true"><span></span></div>
    <span class="loading-text">
      {{ listingsLoaded ? '새 매물 자료를 받는 중입니다' : connectionError ? '대시보드 프로그램과 연결되면 매물 자료를 불러옵니다' : '매물 자료를 불러오는 중입니다. 매물이 많아 몇 초 걸릴 수 있습니다' }}
    </span>
  </div>

  <!-- 네이버 조회(크롬 확장 순차 조회): 보던 목록을 밀어내지 않게 모달로 띄운다. 바깥을 누르거나 Esc, 닫기로 닫는다. -->
  <div v-if="browseOpen" class="overlay browse-overlay" @click.self="browseOpen = false">
    <div class="browse-dialog" role="dialog" aria-modal="true" aria-labelledby="browse-title">
      <BrowseQueue :areas="areas" :extension="ext" :naver-received-at="state?.naverCapture.lastAt ?? null" @close="browseOpen = false" @manage-areas="browseOpen = false; manageAreas()" />
    </div>
  </div>

  <div v-if="running" class="progress">
    <div class="spinner" aria-hidden="true"></div>
    <div class="progress-body">
      <strong>{{ running.message }}</strong>
      <ul v-if="running.sites?.length" class="run-sites" aria-label="사이트별 진행">
        <li v-for="s in running.sites" :key="s.source" class="run-site" :class="[s.status, { partial: sitePartial(s) }]" :title="s.message ?? ''">
          <span class="run-site-name">{{ SOURCE_LABEL[s.source] }}</span>
          <span class="run-site-state">{{ s.status === 'done' && s.message ? s.message : sitePartial(s) ? '일부 빠짐' : SITE_STATE[s.status] }}</span>
        </li>
        <li v-if="running.noticeCount" class="run-site notices">
          <span class="run-site-name">공고</span>
          <span class="run-site-state">{{ running.noticeCount }}곳, 사이트 다음에</span>
        </li>
      </ul>
      <div class="muted small">{{ running.log.slice(-1)[0] ?? '' }}</div>
    </div>
    <button class="btn btn-ghost btn-sm" @click="showLog = !showLog">{{ showLog ? '기록 접기' : '기록 보기' }}</button>
    <button class="btn btn-sm stop" :disabled="running.stopping" title="지금 보던 사이트에서 멈춥니다. 다 모은 사이트 결과는 남습니다" @click="stopRun">
      {{ running.stopping ? '멈추는 중…' : '중단' }}
    </button>
  </div>
  <pre v-if="running && showLog" class="livelog">{{ running.log.join('\n') }}</pre>

  <RunPreviewDialog v-if="runPreview"
    :title="runPreview.title" :sites="runPreview.data?.sites ?? []" :notice-count="runPreview.data?.noticeCount ?? 0"
    :selected-sources="selectedRunSources" :include-notices="runPreview.includeNotices"
    :common-limits="runPreview.commonLimits" :common-price-sites="runCommonPriceSites"
    :rental-only="runPreview.data?.rentalOnly ?? false"
    :loading="runPreview.loading" :starting="runPreview.starting" :error="runPreview.error"
    @close="closeRunPreview" @retry="loadRunPreview" @start="confirmRunPreview"
    @toggle-source="toggleRunSource" @toggle-notices="toggleRunNotices" @toggle-all="toggleAllRunTargets"
    @common-change="changeRunCommonPrice"
  />
  <p v-if="connectionError" class="error">{{ connectionError }}</p>
  <p v-if="error" class="error">{{ error }}</p>

  <div class="layout" :class="{ 'no-side': filtersHidden || tab === 'areas', idle: filterUse === 'all', 'area-layout management-shell': tab === 'areas', 'first-loading': !listingsLoaded }" :aria-busy="!listingsLoaded">
    <FilterPanel
      v-show="!filtersHidden && tab !== 'areas'" v-model="filters" :hidden-count="filterUse === 'all' ? 0 : hiddenCount" :unused="filterUse"
      :deal-choices="dealChoices" :single-deal="tab === 'overview'"
      class="side" @hide="filtersHidden = true"
    />

    <main class="main">
      <template v-if="usesSiteTabs">
        <section class="feed-controls" aria-label="표시한 매물 목록 조건">
          <div class="feed-heading">
            <div class="marked-kinds" role="tablist" aria-label="표시 종류">
              <button
                v-for="k in MARKED_KINDS" :key="k.id" class="marked-kind" :class="{ on: markedKind === k.id }" role="tab"
                :aria-selected="markedKind === k.id" @click="markedKind = k.id"
              >{{ k.label }} <span class="num">{{ markedCounts[k.id] }}</span></button>
            </div>
          </div>
          <fieldset class="source-filter">
            <legend class="sr-only">사이트 선택</legend>
            <span class="filter-label" aria-hidden="true">사이트</span>
            <label v-for="(s, i) in siteTabs" :key="s.id" class="source-choice" :class="{ on: site === s.id }" :title="`${s.total}건, 새 소식 ${s.news}건\n${i + 1}번 키로 선택`">
              <input v-model="site" type="radio" name="listing-site" :value="s.id" />
              {{ s.id === 'all' ? '전체' : s.label }}
              <span class="source-count num" :aria-label="`매물 ${s.total}건`">{{ s.total }}</span>
            </label>
          </fieldset>
        </section>
      </template>

      <template v-if="tab === 'overview'">
        <Overview
          ref="overview" :listings="homes" :live-listing-ids="liveListingIds" :similar-listing-ids="similarListingIds" :filters="filters" :areas="areas" :selected-id="selectedId" :pan-to-selected="panToSelected"
          @visible="setOverviewVisible" @select="(l) => (selectListing(l), scrollToSelected())" @open="openOriginal" @verdict="setVerdict"
          @source="showSource" @raw="showRaw" @areas="(ids) => (filters.areaIds = ids)" @deals="(d) => (filters.deals = d)" @station="toggleStation"
          @area="turnOffArea"
        />
      </template>

      <template v-else-if="tab === 'marked'">
        <div class="listing-layout"><div class="listing-feed">
        <div class="list">
          <ListingCard
            v-for="(l, i) in currentList" :key="l.id" :listing="l" :areas="areas" :selected="i === selected"
            @select="selected = i" @open="openOriginal(l)" @verdict="(v) => setVerdict(l, v)" @source="showSource(l)" @raw="showRaw(l)"
            zone-banner :zone-key-set="zoneCheck.key"
          />
          <p v-if="!currentList.length" class="empty muted">
            <template v-if="site === 'naver' && !listings.some((l) => l.source === 'naver')">
              <span title="네이버 매물은 크롬 확장으로 받습니다. 네이버 부동산 지도에서 동그라미를 눌러 목록을 보면 여기에 모입니다.">네이버 매물 없음, 받은 화면 데이터 {{ state?.naverCapture.total ?? 0 }}건</span>
            </template>
            <template v-else>{{ MARKED_KINDS.find((k) => k.id === markedKind)?.empty }}</template>
          </p>
        </div>
        </div><aside class="listing-side">
          <ListingDetail
            :listing="selectedListing" :areas="areas" @open="selectedListing && openOriginal(selectedListing)"
            @verdict="(v) => selectedListing && setVerdict(selectedListing, v)" @source="selectedListing && showSource(selectedListing)"
            @raw="selectedListing && showRaw(selectedListing)"
          />
        </aside></div>
      </template>

      <template v-else-if="tab === 'auction'">
        <AuctionView
          title="경매" :kind-ids="AUCTION_KINDS"
          :listings="auctions" :outside="auctionsOutside" :areas="areas" :selected-id="selectedId" :pan-to-selected="panToSelected" :running="!!running"
          :kind="auctionKind" :kinds="auctionKinds" @kind="(k) => (auctionKind = k, selected = 0)"
          :sort="auctionSort" @sort="(v) => (auctionSort = v, selected = 0)"
          :notices="trustNotices" :lh-notices="lhByKind[auctionKind]" :lh-outside="auctionKind === 'shop' ? lhAll.shop.length - lhByKind.shop.length : 0"
          :notice-status="noticeStatus" :results="auctionResults.results" :region-stats="auctionResults.stats" :compare="auctionResults.compare" :gus="state?.gus ?? []"
          :house-trades="houseTrades" :house-age="houseAge" :house-fetching="houseFetching" :house-error="houseError"
          @house-age="(a) => (houseAge = a)" @house-fetch="fetchHouseTrades"
          @select="(l) => (selectListing(l), scrollToSelected())" @open="openOriginal" @verdict="setVerdict"
          @source="showSource" @raw="showRaw" @station="toggleStation" @area="turnOffArea"
          @ack-notices="ackNotices" @run="openRunPreview('auction')"
        />
      </template>
      <template v-else-if="tab === 'plot'">
        <AuctionView
          title="집터" :kind-ids="PLOT_KINDS" :sales="plotSales" :trust="false" :links="MODULAR_LINKS" :zone="zoneCheck"
          :plot-share-hidden="plotShareHidden"
          :listings="plotAuctions" :outside="plotOutside" :areas="areas" :selected-id="selectedId" :pan-to-selected="panToSelected" :running="!!running"
          :kind="plotKind" :kinds="plotKinds" @kind="(k) => (plotKind = k, selected = 0)"
          :sort="auctionSort" @sort="(v) => (auctionSort = v, selected = 0)"
          :notices="[]" :lh-notices="lhByKind[plotKind]" :lh-outside="plotKind === 'land' ? lhAll.land.length - lhByKind.land.length : 0"
          :notice-status="noticeStatus" :results="auctionResults.results" :region-stats="auctionResults.stats" :compare="auctionResults.compare" :gus="state?.gus ?? []"
          :house-trades="houseTrades" :house-age="houseAge" :house-fetching="houseFetching" :house-error="houseError"
          @house-age="(a) => (houseAge = a)" @house-fetch="fetchHouseTrades"
          @select="(l) => (selectListing(l), scrollToSelected())" @open="openOriginal" @verdict="setVerdict"
          @source="showSource" @raw="showRaw" @station="toggleStation" @area="turnOffArea"
          @ack-notices="ackNotices" @run="openRunPreview('auction')" @zone-check="checkZones"
        />
      </template>
      <AptView
        v-else-if="tab === 'apt'" :listings="aptAll" :areas="areas" :selected-id="selectedId" :pan-to-selected="panToSelected" :running="!!running"
        :apt-gus="state?.aptGus ?? []" :near-gus="state?.gus ?? []" :region-stats="auctionResults.stats"
        :fill="state?.householdsFill ?? { key: false, last: null }" :filling="householdsFill.running" :fill-error="householdsFill.error" :zone="zoneCheck"
        @visible="setAptVisible" @select="(l) => (selectListing(l), scrollToSelected())" @open="openOriginal" @verdict="setVerdict"
        @source="showSource" @raw="showRaw" @station="toggleStation" @area="turnOffArea"
        @run="openRunPreview('auction')" @gus="setAptGus" @households="setHouseholds" @fill="fillHouseholds" @zone-check="checkZones"
      />
      <LineView
        v-else-if="tab === 'line' && state" :listings="lineListings" :filters="filters" :line-view="state.lineView" :running="!!running"
        :rest-seconds="state.restSeconds" @line-view="setLineView" @run="startLineRun" @open-sites="(a) => openAll(undefined, a)"
        @open="openOriginal" @verdict="setVerdict" @source="showSource" @raw="showRaw"
      />
      <MarketView v-else-if="tab === 'market'" :view="market" :fetching="marketFetching" :error="marketError ?? marketLoadError" :running="!!running" @fetch="fetchMarket" />
      <template v-else-if="tab === 'rooms'">
        <RoomsView
          ref="roomsView" :listings="rooms" :outside="roomsOutside" :areas="areas" :selected-id="selectedId" :pan-to-selected="panToSelected"
          @visible="setRoomsVisible" @select="(l) => (selectListing(l), scrollToSelected())" @open="openOriginal"
          @verdict="setVerdict" @source="showSource" @raw="showRaw" @station="toggleStation" @area="turnOffArea"
        />
      </template>
      <SubscriptionsView v-else-if="tab === 'subs'" :notices="subNotices" :sources="noticeSourcesOf('subscription')" :status="noticeStatus" @ack="ackNotices" />
      <NoticesView
        v-else-if="tab === 'notices'" :notices="rentNotices" :sources="noticeSourcesOf('rent')" :status="noticeStatus"
        :gus="state?.gus ?? []" :names="state?.nearNames ?? []" :inside="filters.insideAreas" @ack="ackNotices"
      />
      <SupportView v-else-if="tab === 'support'" @notices="tab = 'notices'" />
      <FraudView v-else-if="tab === 'fraud'" />
      <ChecklistView v-else-if="tab === 'checklist'" @goto="(t) => (tab = t)" />
      <RunHistory v-else-if="tab === 'runs'" :refresh-key="runsKey" />
      <SitesTab
        v-else-if="tab === 'sites' && state" :state="state" :links="links" :ext-ready="!!ext" :listings="listings" :notices="notices" :notice-status="noticeStatus"
        @run-site="openRunPreview"
      />
      <AreaSettings v-else-if="tab === 'areas' && state" :areas="state.areas" :restore="state.areaRestore" @changed="refreshState" @browse="backToBrowse" @alerts="tab = 'alerts'" />
      <AlertsTab
        v-else-if="tab === 'alerts' && state" :settings="state.alerts" :areas="state.areas" :visible="visibleMode" :auto-time="state.autoCheck.time" :auto-day="state.autoCheck.day" :notice-time="state.autoCheck.noticeTime"
        :auto-times="autoTimes" :running="!!running" :rest-seconds="state.restSeconds" @changed="refreshState" @visible="(v) => (visibleMode = v)"
        @auto-time="(time) => setAutoCheck({ time })" @auto-day="(day) => setAutoCheck({ day })" @notice-time="(noticeTime) => setAutoCheck({ noticeTime })" @manage-areas="tab = 'areas'"
      />
    </main>
  </div>

  <div v-if="openNote || courtNote" class="toasts">
    <div v-if="openNote" class="toast" :class="{ err: !openNote.ok }" role="status">{{ openNote.text }}</div>
    <div v-if="courtNote" class="toast" :class="{ err: !courtNote.ok }" role="status">{{ courtNote.text }}</div>
  </div>

  <div v-if="sourceOf" class="overlay" @click.self="sourceOf = null">
    <div class="dialog">
      <div class="dialog-head">
        <h3>이 매물을 모은 화면</h3>
        <button class="btn btn-sm" @click="sourceOf = null">닫기</button>
      </div>
      <p class="muted small">
        조회 #{{ sourceOf.ref.runId }}, {{ SOURCE_LABEL[sourceOf.listing.source] }},
        <a v-if="sourceOf.ref.pageUrl" :href="sourceOf.ref.pageUrl" target="_blank" rel="noopener">그때 연 페이지</a>
      </p>
      <img v-if="sourceOf.ref.screenshot" :src="sourceOf.ref.screenshot" alt="조회 당시 화면" class="shot" />
    </div>
  </div>

  <div v-if="rawOf" class="overlay" @click.self="rawOf = null">
    <div class="dialog">
      <div class="dialog-head">
        <h3 title="사이트가 준 원래 값을 도구가 어떻게 바꿔 저장했는지입니다. 추정한 값은 설명에 적혀 있습니다.">원본 데이터: {{ SOURCE_LABEL[rawOf.listing.source] }} {{ rawOf.listing.sourceId }}</h3>
        <button class="btn btn-sm" @click="rawOf = null">닫기</button>
      </div>
      <table class="explain">
        <thead><tr><th>항목</th><th>사이트가 준 값</th><th>저장한 값</th><th>설명</th></tr></thead>
        <tbody>
          <tr v-for="row in rawOf.explain" :key="row.label">
            <td><strong>{{ row.label }}</strong></td>
            <td class="mono">{{ row.raw }}</td>
            <td>{{ row.value }}</td>
            <td class="muted">{{ row.note ?? '' }}</td>
          </tr>
          <tr v-if="!rawOf.explain.length"><td colspan="4" class="muted" title="다음 조회 때 채워집니다">설명표 없음</td></tr>
        </tbody>
      </table>
      <details>
        <summary>사이트 데이터 전체 보기</summary>
        <pre class="rawjson">{{ rawOf.raw ? JSON.stringify(rawOf.raw, null, 2) : '저장된 원본이 없습니다. 다음 조회 때 채워집니다.' }}</pre>
      </details>
    </div>
  </div>
  </div>
</template>

<style scoped>
.top {
  position: sticky; top: 0; z-index: 20;
  display: grid; grid-template-columns: minmax(160px, 1fr) auto minmax(240px, 1fr); align-items: center; gap: 16px;
  padding: 12px 24px; background: var(--surface); border-bottom: 1px solid var(--line);
}
.brand { display: grid; gap: 2px; min-width: 0; }
h1 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }
.areas-line { font-size: 12px; max-width: 300px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.controls { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 8px; min-width: 0; }
.run { min-height: 38px; padding: 0 14px; font-size: 13px; }
.missed { border-color: var(--new); color: var(--new); }
.more-menu { position: relative; }
.more-trigger { display: flex; align-items: center; gap: 7px; min-height: 38px; padding: 0 10px; border: 1px solid var(--line); border-radius: 7px; background: var(--surface); color: var(--ink-2); font-size: 13px; font-weight: 600; }
.more-trigger.on { color: var(--accent); background: var(--accent-soft); border-color: var(--line-strong); }
.management-menu { position: absolute; right: 0; top: calc(100% + 8px); width: min(300px, calc(100vw - 32px)); padding: 8px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); box-shadow: 0 10px 30px #16202e21; }
.management-menu nav { display: grid; }
.management-menu nav button { display: flex; align-items: center; justify-content: space-between; min-height: 40px; padding: 8px 12px; border: 0; border-radius: 6px; background: transparent; text-align: left; font: inherit; color: var(--ink-2); }
.management-menu nav button:hover, .management-menu nav button[aria-current='page'] { background: var(--surface-2); color: var(--ink); }
.when { display: grid; gap: 8px; padding: 12px; margin-top: 6px; border-top: 1px solid var(--line); font-size: 12px; color: var(--muted); }
.when .linkish { text-align: left; }
.issue-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--new); }
.menu-name { display: inline-flex; align-items: center; gap: 7px; }
.linkish {
  padding: 0; border: 0; background: none; font: inherit; color: var(--muted); cursor: pointer;
  text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px;
}
.linkish:hover { color: var(--ink); }
.linkish.err { margin-left: 6px; color: var(--new); font-weight: 700; text-decoration: none; }
/* ▾ 메뉴 상자(조회하기 옆 탭 하나만 조회) */
.open-menu {
  position: absolute; right: 0; top: calc(100% + 6px); z-index: 30; display: grid; gap: 4px; min-width: 260px; padding: 12px;
  background: var(--surface); border: 1px solid var(--line-strong); border-radius: 12px; box-shadow: 0 10px 30px rgba(22, 32, 46, .18);
}
.menu-label { margin-top: 2px; font-size: 12px; font-weight: 700; color: var(--muted); }
.menu-areas { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
.menu-area { min-height: 36px; padding: 0 12px; border: 1px solid var(--line-strong); border-radius: 999px; background: var(--surface); font-size: 14px; font-weight: 700; }
.menu-area.on { background: var(--ink); border-color: var(--ink); color: #fff; }
.menu-link { display: flex; align-items: center; min-height: 40px; padding: 0 10px; border-radius: 8px; font-size: 15px; font-weight: 600; color: var(--ink-2); text-decoration: none; }
.menu-link:hover { background: var(--surface-2); color: var(--ink); }
/* 조회하기 + ▾ 메뉴(탭 하나만 조회) */
.runall { position: relative; display: flex; }
.run-main { border-radius: 10px 0 0 10px; }
.run-more { min-height: 38px; width: 30px; margin-left: 1px; padding: 0; border-radius: 0 10px 10px 0; font-size: 13px; }
.run-menu { min-width: 300px; }
.run-scope {
  display: grid; gap: 2px; padding: 8px 10px; border: 0; border-radius: 8px; background: transparent;
  font: inherit; text-align: left; color: var(--ink-2); cursor: pointer;
}
.run-scope:hover { background: var(--surface-2); color: var(--ink); }
.run-scope.here { background: var(--accent-soft); }
.run-scope-name { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 700; }
/* 사이트 이름 중간(예: '공고/는')에서 줄이 바뀌지 않게 띄어쓰기에서만 줄을 바꾼다. */
.run-scope-what { font-size: 12px; color: var(--muted); word-break: keep-all; }
.here-chip { padding: 0 6px; border-radius: 999px; background: var(--surface); font-size: 11px; font-weight: 700; color: var(--accent); }

.progress {
  display: flex; align-items: center; gap: 14px; padding: 12px 24px;
  background: #eef3fb; border-bottom: 1px solid var(--line);
}
/* 매물 자료 불러오는 중: 머리말 아래 얇은 띠(왔다 갔다 하는 막대)와 문구. 처음 불러올 때는 아래 목록을 흐리게 둔다. */
.loading-bar { display: flex; align-items: center; gap: 12px; padding: 8px 24px; background: var(--accent-soft); border-bottom: 1px solid var(--line); }
.loading-track { position: relative; flex: 0 0 160px; height: 4px; overflow: hidden; border-radius: 999px; background: var(--line); }
.loading-track span { position: absolute; inset: 0 auto 0 0; width: 40%; border-radius: inherit; background: var(--accent); animation: loading-slide 1.1s ease-in-out infinite; }
@keyframes loading-slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
@media (prefers-reduced-motion: reduce) { .loading-track span { animation: none; width: 100%; opacity: .6; } }
.loading-text { font-size: 14px; font-weight: 600; color: var(--ink-2); }
.layout.first-loading .main { opacity: .45; transition: opacity .2s; }
.progress-body { flex: 1; display: grid; gap: 6px; min-width: 0; }
.run-sites { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
.run-site {
  display: inline-flex; align-items: baseline; gap: 6px; padding: 3px 10px; border: 1px solid var(--line-strong); border-radius: 999px;
  background: var(--surface); font-size: 13px; color: var(--muted);
}
.run-site-name { font-weight: 700; color: var(--ink-2); }
.run-site.running { border-color: var(--accent); background: var(--accent-soft); }
.run-site.running .run-site-state { color: var(--accent); font-weight: 700; }
.run-site.done .run-site-state { color: var(--ink-2); }
.run-site.error { border-color: var(--new); }
.run-site.error .run-site-state { color: var(--new); font-weight: 700; }
.run-site.error.partial { border-color: var(--up); }
.run-site.error.partial .run-site-state { color: var(--up); }
.run-site.skipped, .run-site.waiting { opacity: 0.75; }
.run-site.notices { border-style: dashed; }
.progress .stop { border-color: var(--new); color: var(--new); }
.spinner { width: 22px; height: 22px; border-radius: 50%; border: 3px solid #c8d6ee; border-top-color: var(--accent); animation: spin 0.9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
.livelog { margin: 0; padding: 12px 24px; background: var(--ink); color: #e8edf3; font-size: 13px; max-height: 240px; overflow: auto; white-space: pre-wrap; }
/* 오류 문구 줄(p.error)에만 건다. 조회 진행 칩(li.run-site)도 상태가 error면 같은 클래스가 붙어서,
   예전에는 그 칩에 위와 좌우 여백이 붙어 칩 사이가 벌어지고 같은 줄의 다른 칩이 늘어나 글자가 위로 붙었다. */
.err, p.error { color: var(--new); font-weight: 600; }
p.error { margin: 8px 24px 0; }
.small { font-size: 13px; }

.layout { display: grid; grid-template-columns: 280px minmax(0, 1fr); grid-template-areas: 'filters content'; gap: 24px; padding: 22px 28px 60px; align-items: start; }
.layout.no-side { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'content'; }
.layout.area-layout.management-shell { margin-block: 18px 60px; padding: 0; }
.show-filters {
  align-self: center; min-height: 40px; margin-right: 8px; padding: 0 14px; border: 1px solid var(--line-strong); border-radius: 10px;
  background: var(--surface); font-size: 14px; font-weight: 700; color: var(--ink-2);
}
.side {
  grid-area: filters; position: sticky; top: calc(var(--app-header-height) + 16px); max-height: calc(100dvh - var(--app-header-height) - 32px);
  overflow: auto; padding-right: 4px;
}
.main { grid-area: content; display: grid; gap: 20px; min-width: 0; }
/* 표시한 매물: 종류 칸(관심, 별로, 버림) */
.marked-kinds { display: flex; flex-wrap: wrap; gap: 6px; }
.marked-kind {
  min-height: 34px; padding: 0 14px; border: 1px solid var(--line-strong); border-radius: 8px;
  background: var(--surface); font: 700 14px var(--font); color: var(--ink-2); cursor: pointer;
}
.marked-kind .num { margin-left: 4px; font-weight: 600; color: var(--muted); }
.marked-kind:hover { border-color: var(--ink-2); }
.marked-kind.on { background: var(--ink); border-color: var(--ink); color: #fff; }
.marked-kind.on .num { color: #fff; }
/* 표시한 매물: 목록(왼쪽)과 고른 매물 상세(오른쪽, 따라 내려옴). 좁으면 상세가 목록 아래로 간다. */
.listing-layout { display: grid; grid-template-columns: minmax(0, 1fr) 270px; gap: 22px; align-items: start; }
.listing-feed { display: grid; gap: 16px; min-width: 0; }
.listing-side { position: sticky; top: calc(var(--app-header-height) + 16px); min-width: 0; }
.tabs { min-width: 0; display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 3px; }
.tab {
  position: relative; display: inline-flex; align-items: center; min-height: 42px; padding: 0 12px;
  border: 0; border-radius: 7px; background: transparent; white-space: nowrap;
  font-size: 14px; font-weight: 650; color: var(--ink-2);
}
.tab:hover { color: var(--ink); background: var(--surface-2); }
.tab.on { color: var(--workspace-selected-ink); background: var(--workspace-selected); }
.count { margin-left: 5px; font-size: 12px; font-weight: 500; color: var(--muted); }
.tab.on .count { color: #cfdef1; }
.nav-dot { width: 5px; height: 5px; margin-left: 5px; align-self: flex-start; margin-top: 10px; border-radius: 50%; background: var(--new); }
.tab.on .nav-dot { background: #ffd2dd; }
.feed-controls { display: grid; gap: 10px; }
.feed-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 16px; }
.feed-heading h2 { margin: 0; font-size: 22px; font-weight: 700; }
.feed-heading h2 .num { margin-left: 4px; }
.source-filter { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 18px; min-width: 0; margin: 0; padding: 4px 0 12px; border: 0; border-bottom: 1px solid var(--line); }
.filter-label { color: var(--muted); font-size: 12px; }
.source-choice { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; font-size: 13px; color: var(--ink-2); cursor: pointer; }
.source-choice.on { color: var(--ink); font-weight: 650; }
.source-choice input { margin: 0; width: 14px; height: 14px; }
.source-count { font-size: 12px; color: var(--muted); font-weight: 400; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
.list { display: grid; gap: 8px; container-type: inline-size; }
.empty { padding: 40px 0; text-align: center; }

.toasts {
  position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 80;
  display: grid; gap: 8px; justify-items: center; width: max-content; max-width: min(640px, calc(100vw - 32px));
}
.toast {
  padding: 12px 18px; border-radius: 10px; background: var(--ink); color: #fff; font-size: 14px; font-weight: 600; box-shadow: 0 8px 24px rgba(22, 32, 46, .3);
}
.toast.err { background: var(--new); }
.overlay.browse-overlay { align-items: start; overflow: auto; }
.browse-dialog { position: relative; width: min(1100px, 100%); margin-block: 8px; }
.browse-dialog :deep(.browse-queue) { width: 100%; margin: 0; box-shadow: 0 16px 48px rgba(22, 32, 46, .3); }
.overlay { position: fixed; inset: 0; background: rgba(22, 32, 46, .45); display: grid; place-items: center; padding: 24px; z-index: 50; }
.dialog { background: var(--surface); border-radius: 12px; width: min(1100px, 100%); max-height: 90vh; overflow: auto; padding: 20px; display: grid; gap: 10px; }
.dialog-head { display: flex; align-items: center; justify-content: space-between; }
.dialog h3 { margin: 0; }
.shot { width: 100%; border: 1px solid var(--line); border-radius: 8px; }
.explain { width: 100%; border-collapse: collapse; font-size: 14px; }
.explain th, .explain td { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
.explain th { background: var(--surface-2); font-size: 13px; color: var(--ink-2); }
.mono { font-family: ui-monospace, Consolas, monospace; font-size: 13px; overflow-wrap: anywhere; }
.rawjson { margin: 8px 0 0; padding: 12px; background: var(--ink); color: #e8edf3; border-radius: 8px; font-size: 12px; max-height: 420px; overflow: auto; }
summary { cursor: pointer; font-weight: 600; }

@media (max-width: 1460px) {
  .top { grid-template-columns: minmax(0, 1fr) auto; gap: 10px 16px; }
  .tabs { grid-column: 1 / -1; grid-row: 2; justify-content: flex-start; }
}
@media (max-width: 1250px) {
  .listing-layout { grid-template-columns: minmax(0, 1fr); }
  .listing-side { position: static; }
}
/* 좁으면 헤더는 따라 내려오지 않고, 필터 칸은 본문 위로 간다. */
@media (max-width: 900px) {
  .top { position: static; padding: 14px 16px; }
  .layout { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'filters' 'content'; padding: 20px 16px 40px; }
  .layout.no-side, .layout.idle { grid-template-areas: 'content'; padding: 20px 16px 40px; }
  .layout.idle > .side { display: none; }
  .side { position: static; max-height: none; }
}
@media (max-width: 520px) {
  .top { display: flex; flex-wrap: wrap; gap: 12px; }
  .brand, .controls { width: 100%; }
  .controls { position: relative; justify-content: flex-start; }
  .tabs { width: 100%; order: 3; gap: 2px; }
  .tab { min-height: 42px; padding-inline: 9px; font-size: 13px; }
  .more-menu, .runall { position: static; }
  .management-menu { right: 0; }
  .open-menu, .run-menu { right: 0; min-width: 0; width: min(320px, 100%); }
  .source-filter { gap: 4px 14px; }
  .layout, .layout.no-side, .layout.idle { padding: 18px 12px 36px; }
}
</style>
