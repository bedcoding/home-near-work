<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { hasRegions, regionRelation, selectedArea } from '../../../shared/regions';
import { DEAL_LABEL, SOURCE_LABEL, type Area, type ListingView, type PriceOption, type TradeRef, type Verdict } from '../../../shared/types';
import { ago, dateTime, distanceText, manwon, money, nearest, perPyeong, priceAmount, priceText, pyeong, pyeongExact } from '../format';
import { auctionSiteLinks, claimsChip, isAuction, saleDateOf, saleDay, type ExpectedPrice } from '../auction';
import { isNoOption } from '../filters';
import { KIND_LABEL, kindOf } from '../kinds';
import { isRoomStay, roomRange as rangeOf, roomTypesText } from '../rooms';
import { naverLink, naverMapLink } from '../naverPlaces';
import { addressSiteLinks, copyText, priceSiteLinks } from '../priceSites';
import { redevChip } from '../zones';
import { loanView } from '../loans';
import { cannotGet, profile } from '../profile';
import { walkTimes } from '../walk';
import { WALK_KMH } from '../../../shared/walk';
import { convertedRent, loanMonthly } from '../rentRate';
import { ledgerChips } from '../ledger';
import { mapPriceChangeLines } from '../mapPriceChange';
import CountTooltip from './CountTooltip.vue';
import ZoneBanner from './ZoneBanner.vue';
import { dabangAddressBusy, dabangAddressErrors, dabangAddresses, loadDabangAddress } from '../dabangAddress';
import { looksSeen, markSeen, marksOf, NOTE_MAX, saveNote, setContacted } from '../marks';
import { firstSeenLabel, firstSeenTitle, sameSpotLabel, sameSpotTitle, staleLabel, staleSeenAt, staleTitle } from '../freshness';

const props = defineProps<{
  listing: ListingView;
  areas: Area[];
  selected: boolean;
  /** 처음 수집한 지 24시간이 안 됐고 같은 자리에 먼저 본 매물이 없다('N시간 전 첫 수집' 노란 이름표) */
  liveCollected?: boolean;
  /** 처음 수집한 지 24시간이 안 됐지만 같은 자리에 먼저 본 매물이 있다('11/20부터 있던 매물과 비슷' 회색 이름표) */
  similarCollected?: boolean;
  /** 매각기일별로 묶어 보이는 곳(경매 탭)에서는 카드에 매각기일을 쓰지 않는다. */
  hideSaleDate?: boolean;
  /** 경매 탭: 감정가 × 지역 매각가율로 낸 예상 낙찰가(동이나 구 평균, 서울 평균) */
  expect?: ExpectedPrice[];
  /**
   * 재개발 구역 안 매물이면 이름표 줄 맨 위에 경고 띠(ZoneBanner)를 붙인다. zoneKeySet은 토지이용계획 인증키가 있는지.
   * 예전에는 부모가 띠를 v-for 안의 슬롯으로 넘겼는데, 그러면 Vue가 부모를 다시 그릴 때마다 카드를 전부 다시 그려서
   * (펼친 카드가 수천 장이면 그것만 1초 넘게) 띠는 카드가 직접 그린다.
   */
  zoneBanner?: boolean;
  zoneKeySet?: boolean;
  /**
   * 매물 탭에서 지도로 고른 매물 한 장을 보이는 모양: 짙은 머리(사진, 가격, 매달 드는 돈), 숫자 상자, 링크 줄, 단추 줄.
   * 닫기 단추가 있고 누르면 close를 알린다. 다른 탭의 목록은 예전 모양 그대로다.
   */
  picked?: boolean;
  /**
   * picked 모양을 매물 탭 묶음 목록의 나머지 매물(아직 안 고른 매물)에 쓸 때: 머리를 밝게 두어 고른 매물(짙은 머리)과 가르고 닫기 단추를 숨긴다.
   * 누르면 select를 알려 그 매물이 짙은 머리 카드가 된다.
   */
  quiet?: boolean;
}>();
const emit = defineEmits<{ open: []; verdict: [Verdict | null]; source: []; raw: []; select: []; close: [] }>();

const l = computed(() => props.listing);
/**
 * 내가 남긴 표시('봤음', '📞 문의함', 메모). 매물은 깊이 감시하지 않아서 이 매물의 표시 횟수(marksOf)로 바뀐 것을 알고 다시 그린다.
 * 관심, 별로, 버림과 '버림한 매물과 비슷'도 같은 때 다시 그려진다.
 */
const marks = computed(() => (marksOf(props.listing.id), {
  seen: looksSeen(props.listing), contactedAt: props.listing.contactedAt ?? null, note: props.listing.note ?? null,
}));

/** 메모 고치는 중인지와 고치는 글 */
const editingNote = ref(false);
const noteDraft = ref('');
const noteInput = ref<HTMLInputElement | null>(null);
async function startNote() {
  noteDraft.value = props.listing.note ?? '';
  editingNote.value = true;
  await nextTick();
  noteInput.value?.focus();
}
function commitNote() {
  saveNote(props.listing, noteDraft.value);
  editingNote.value = false;
}
// 다방은 목록에 주소가 없다. '주소 보기'를 누르면 그 방 하나의 지번 주소만 받아 온다.
const addressText = computed(() => l.value.address ?? dabangAddresses.get(l.value.id) ?? '주소 모름');
const canLoadAddress = computed(() => l.value.source === 'dabang' && !l.value.address && !dabangAddresses.has(l.value.id));
const near = computed(() => nearest(props.listing, props.areas));
const regionMode = computed(() => hasRegions(props.areas));
const relation = computed(() => regionRelation(props.listing, props.areas));
const scopeLabel = computed(() => selectedArea(props.listing, props.areas)?.name ?? (relation.value === 'unknown' ? '지역 모름' : '주변'));
const kind = computed(() => kindOf(props.listing));
/** 정비사업 구역 안이면 물딱지 표시(지금 사면 조합원이 못 되는지와 판 사람 조건) */
const redev = computed(() => redevChip(props.listing, kind.value === 'land'));
/** 사는 매물이면 대출 신호등(디딤돌, 신생아 특례, 보금자리론, 내 소득으로 못 받는 것은 뺌)과 일반 주택담보대출 한도 */
const loan = computed(() => loanView(props.listing, cannotGet));
const claims = computed(() => claimsChip(props.listing));
/** 건축물대장 표시(근린생활시설 용도, 위반건축물) */
const ledger = computed(() => ledgerChips(props.listing));
const eokText = (manwon: number) => `${manwon / 10000}억`;
/** 경매(법원경매, 온비드)는 사진을 받지 않아 사진 칸을 두지 않는다. */
const noThumb = computed(() => isAuction(l.value));
/** 고시원과 쉐어: 면적, 관리비, 층을 주지 않는 곳이라 그 칸을 두지 않고, 유형은 종류 칩 하나로 보인다. */
const room = computed(() => isRoomStay(props.listing));
/** 고시원과 쉐어의 가격 둘(가장 싼 방, 비싼 방)을 한 줄로 이은 것 */
const roomRange = computed(() => rangeOf(props.listing));
/** 월세 보증금이나 전세금을 월세로 바꾼 값(보증금이 다른 집이나 전세와 월세를 견줄 때) */
const converted = computed(() => (room.value ? null : convertedRent(props.listing)));
/** 보증금을 전세대출로 낼 때 매달 나가는 돈(월세 + 이자) */
const loanCost = computed(() => (room.value ? null : loanMonthly(props.listing)));
/** 지도에 꽂은 핀마다 걸어서 몇 분(핀이 없거나 이 매물까지 못 쟀으면 빈 목록) */
const walks = computed(() => walkTimes(props.listing.id));
/** 걷는 시간 칸의 설명: 핀마다 길을 따라 잰 거리와 시간, 잰 방법 */
const walkTip = computed(() =>
  [
    ...walks.value.map((w) => `${w.pin.name}까지 길을 따라 ${distanceText(w.meters)}, 걸어서 ${w.minutes}분`),
    `걷는 속도 시속 ${profile.value.walkKmh ?? WALK_KMH}km(설정 탭 내 조건에서 바꿈). 오픈스트리트맵 길로 잰 값이라 신호 대기, 오르막, 단지 출입문은 안 셉니다.`,
    '다방처럼 좌표를 흐리게 주는 사이트는 조금 다를 수 있습니다.',
  ].join('\n'),
);
/** '네이버 단지' 단추: 이 매물이 단지 매물이거나 같은 자리 단지를 찾으면 그 단지 화면(아니면 없음) */
const naver = computed(() => naverLink(l.value));
/** '네이버 지도' 단추: 네이버 지도에서 이 매물 좌표를 찾아 핀을 찍어 연다(회사까지 시간 보기) */
const naverMap = computed(() => naverMapLink(l.value));
/** 'KB부동산', '호갱노노' 단추: 두 사이트 지도를 이 매물 자리 가운데로 열어 주변 시세를 본다 */
const priceSites = computed(() => priceSiteLinks(l.value));
/** '집품', '부동산플래닛' 단추: 번지까지 있으면 그 건물로, 동까지만 있으면 그 동으로 연다(다방은 '주소 보기'로 받은 주소도 본다) */
const addressSites = computed(() => addressSiteLinks(l.value, l.value.address ?? dabangAddresses.get(l.value.id)));
/** 경매 물건을 다른 경매 사이트에서 여는 주소 */
const siteLinks = computed(() => auctionSiteLinks(props.listing));

const changeText = computed(() => {
  const c = l.value.priceChange;
  if (!c) return null;
  const label = c.type === 'price_down' ? '가격 인하' : c.type === 'price_up' ? '가격 인상' : '가격 변동';
  const before = c.before.map(priceText).join(', ');
  const after = c.after.map(priceText).join(', ');
  return { label, detail: `${before} → ${after}`, tone: c.type === 'price_down' ? 'chip-down' : c.type === 'price_up' ? 'chip-up' : 'chip-muted' };
});

/** 매물 값(경매는 최저가)이 같은 단지, 전용면적 실거래 중간값보다 이만큼(%) 넘게 낮으면 초록으로 보인다(거래가 2건 이상일 때) */
const BELOW_PCT = 5;
/** 단지를 맞춘 방법 */
const TRADE_BASIS: Record<TradeRef['basis'], string> = {
  jibun: '주소 지번이 실거래 번지와 같음',
  name: '같은 법정동에서 단지 이름이 같음',
  parcel: '네이버 단지 좌표로 찾은 필지 번지가 실거래 번지와 같음',
};
/** 아파트 경매와 공매와 네이버 매매의 실거래 비교(같은 단지, 같은 전용면적): 많이 낮으면 초록 이름표, 아니면 흐린 기준 값 */
const tradeChip = computed(() => {
  const t = l.value.trade;
  if (!t) return null;
  const pct = `${t.diffPct > 0 ? '+' : ''}${t.diffPct.toFixed(1)}%`;
  const auction = isAuction(l.value);
  const area = t.areaMin === t.areaMax ? `${t.areaMin}㎡` : `${t.areaMin}~${t.areaMax}㎡`;
  const title = [
    `국토부 실거래 ${t.complex}(${t.jibun}) 전용 ${area}, 최근 ${t.months}개월 ${t.count}건: 중간값 ${manwon(t.median)}(${manwon(t.min)} ~ ${manwon(t.max)})`,
    `가장 최근 거래: ${t.latest.date.replace(/-/g, '.')} ${manwon(t.latest.price)}, ${t.latest.areaM2}㎡${t.latest.floor != null ? `, ${t.latest.floor}층` : ''}`,
    `단지 맞춘 방법: ${TRADE_BASIS[t.basis]}. 전용면적은 0.5㎡ 안으로 같은 거래만 봤습니다.`,
    `이 ${auction ? '물건 최저가' : '매물 값'}는 중간값보다 ${pct}입니다. ${BELOW_PCT}% 넘게 낮고 거래가 2건 이상이면 초록으로 보입니다.`,
    auction ? '최저가는 입찰 시작 값이라 낙찰가는 보통 이보다 높습니다.' : '매물 값은 부르는 값(호가)입니다.',
    '층, 향, 수리 상태는 따지지 않았고, 최근 한두 달 거래는 신고 기한(30일) 안이라 덜 들어왔을 수 있습니다.',
  ].join('\n');
  if (t.count >= 2 && t.diffPct <= -BELOW_PCT) return { text: `${auction ? '최저가 ' : ''}실거래보다 ${Math.round(-t.diffPct)}% 낮음`, tone: 'chip-down', title };
  return { text: `실거래 중간 ${manwon(t.median)}`, tone: 'chip-muted', title };
});

/** 가격 칸의 작은 거래 이름. 경매 금액은 최저가다. */
const dealName = (p: PriceOption) => (p.deal === 'auction' ? '최저가' : DEAL_LABEL[p.deal]);

/** 경매 최저가가 감정가의 몇 %인지. */
const appraisal = computed(() => {
  const a = l.value.auction;
  const price = l.value.prices[0]?.price;
  if (!a?.appraisal || !price) return null;
  return { rate: Math.round((price / a.appraisal) * 100), amount: money(a.appraisal), title: `감정가 ${money(a.appraisal)}, 최저가는 그 ${Math.round((price / a.appraisal) * 100)}%` };
});

/** 첫 가격이 월세나 단기면 셋째 칸에 관리비, 아니면 전용 평당 가격을 둔다. */
const monthlyFirst = computed(() => {
  const deal = l.value.prices[0]?.deal;
  return deal === 'monthly' || deal === 'short';
});
const third = computed(() => {
  const x = l.value;
  if (monthlyFirst.value) return { value: x.maintenance == null ? '?' : manwon(x.maintenance), label: '관리비', title: undefined };
  const v = perPyeong(x);
  const p = x.prices[0];
  return {
    value: v == null ? '?' : manwon(v),
    label: '평당',
    title: v == null || x.areaM2 == null ? undefined : `${dealName(p)} ${priceAmount(p)} ÷ 전용 ${pyeongExact(x.areaM2)}평`,
  };
});

const floor = computed(() => {
  const x = l.value;
  return {
    value: x.basement ? '반지하' : x.rooftop ? '옥탑' : x.floor != null ? `${x.floor}층` : '?',
    sub: x.totalFloors ? `총 ${x.totalFloors}층` : '',
  };
});

/** 제목 칸. 경매는 사건번호(물건번호). 집토스 제목은 방 구조, 동, 건물 용도를 이은 것이라 칩과 주소에 겹쳐서 쓰지 않는다. */
const titleText = computed(() => {
  const x = l.value;
  if (x.auction) return `${x.auction.caseNo}${x.auction.itemNo !== '1' ? `(${x.auction.itemNo})` : ''}`;
  if (x.source === 'ziptoss') return null;
  return x.title || null;
});

/** 방 구조 칩(원룸, 투룸 등. 고시원과 쉐어는 '고시원과 원룸텔' 같은 종류). 경매는 방 구조를 주지 않는다. */
const roomChip = computed(() => (room.value ? roomTypesText(l.value) : isAuction(l.value) ? null : l.value.roomLabel));

/** 사이트가 준 건물 유형이 유형 칩이나 방 구조 칩과 다를 때만 보인다(예: 제2종근린생활시설(고시원)). */
const rawType = computed(() => {
  const t = l.value.buildingType?.trim();
  const plain = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');
  return t && plain(t) !== plain(KIND_LABEL[kind.value]) && plain(t) !== plain(roomChip.value ?? '') ? t : null;
});

/** 주소 뒤에 붙는 나머지 정보. */
const extras = computed(() => {
  const x = l.value;
  const out: string[] = [];
  if (rawType.value) out.push(rawType.value);
  if (!monthlyFirst.value && x.maintenance != null) out.push(`관리비 ${manwon(x.maintenance)}`);
  if (x.elevator != null) out.push(x.elevator ? '엘리베이터 있음' : '엘리베이터 없음');
  if (x.builtYear) out.push(`${x.builtYear}년 준공`);
  if (x.availableFrom) out.push(`입주 ${x.availableFrom}`);
  // 옵션: 사이트가 준 목록이 있으면 앞의 넷, 없으면 풀옵션 표시
  const list = x.options?.list ?? [];
  if (list.length) out.push(`옵션 ${list.slice(0, 4).join(', ')}${list.length > 4 ? ` 외 ${list.length - 4}` : ''}`);
  else if (x.options?.full) out.push('풀옵션');
  const sale = saleDateOf(x);
  if (sale && !props.hideSaleDate) out.push(`매각기일 ${saleDay(sale).day}`);
  out.push(`처음 본 날 ${ago(x.firstSeenAt)}`);
  return out;
});

/**
 * 네이버 매물은 크롬 확장으로 목록을 볼 때 들어오므로, 마지막으로 목록에 뜬 시각을 '네이버에서 N일 전 봄'으로 보여 준다.
 * 대시보드에서 눌러 본 '봤음'(seenAt)과는 따로다.
 */
const seenNaver = computed(() => (l.value.source === 'naver' ? l.value.lastSeenAt : null));

/** 사이트를 더 최근에 모았는데 이 매물은 일주일 넘게 다시 잡히지 않았으면 그 마지막 수집 시각('마지막 수집 11/28' 이름표). 네이버는 위 이름표로 본다. */
const staleAt = computed(() => staleSeenAt(l.value));

// ---------- 고른 매물 카드(picked)에서만 쓰는 값 ----------

/**
 * 관리비 줄. 환산 월세나 대출 시 월에 더하지 않고 따로 보인다(쓸모 있는 관리비와 월세를 옮겨 적은 관리비가 섞여 있어서).
 * 세 드는 매물은 관리비를 모르면 '모름'이라고 적고, 사는 매물은 값이 있을 때만 보인다.
 */
const fee = computed(() => {
  const x = l.value;
  if (room.value) return null;
  if (x.maintenance != null) return { known: true, text: x.maintenance === 0 ? '0만' : manwon(x.maintenance) };
  const rental = x.prices.some((p) => p.deal === 'monthly' || p.deal === 'short' || p.deal === 'jeonse');
  return rental ? { known: false, text: '모름' } : null;
});

/** 숫자 상자 아랫줄에 이름과 값으로 보일 나머지 정보(예전 카드의 주소 뒤 글과 같은 내용, 관리비는 머리로 올라감) */
const facts = computed(() => {
  const x = l.value;
  const out: { label: string; value: string }[] = [];
  if (rawType.value) out.push({ label: '유형', value: rawType.value });
  if (x.elevator != null) out.push({ label: '엘리베이터', value: x.elevator ? '있음' : '없음' });
  if (x.builtYear) out.push({ label: '준공', value: `${x.builtYear}년` });
  if (x.availableFrom) out.push({ label: '입주', value: x.availableFrom });
  const list = x.options?.list ?? [];
  if (list.length) out.push({ label: '옵션', value: `${list.slice(0, 4).join(', ')}${list.length > 4 ? ` 외 ${list.length - 4}` : ''}` });
  else if (x.options?.full) out.push({ label: '옵션', value: '풀옵션' });
  const sale = saleDateOf(x);
  if (sale && !props.hideSaleDate) out.push({ label: '매각기일', value: saleDay(sale).day });
  out.push({ label: '처음 본 날', value: ago(x.firstSeenAt) });
  return out;
});

/**
 * 고른 매물 카드의 가격 변동 줄. 아직 확인하지 않은 변동이 없으면 확인한 마지막 변동(latestPriceChange)을 쓴다.
 * 내림은 초록, 올림은 주황으로 칠한다.
 */
const priceHistory = computed(() => {
  const c = l.value.priceChange ?? l.value.latestPriceChange ?? null;
  const lines = mapPriceChangeLines(c);
  if (!c || !lines.length) return null;
  const tone = c.type === 'price_down' ? 'down' : c.type === 'price_up' ? 'up' : '';
  return { lines, tone, when: c.at ? ago(c.at) : '' };
});

/** 링크 글자 끝의 화살표를 뗀다(고른 매물 카드의 링크 줄은 밑줄로 링크임을 보인다). */
const plain = (label: string) => label.replace(/\s*↗$/, '');
</script>

<template>
  <!-- 매물 탭에서 지도로 고른 매물 한 장 -->
  <article
    v-if="picked" class="pcard" :class="{ discarded: l.verdict === 'discard', gone: l.status === 'gone', meh: l.verdict === 'meh', quiet }"
    @click="emit('select'), markSeen([l])"
  >
    <header class="pc-head">
      <div v-if="!noThumb" class="pc-thumb" :style="l.thumbnail ? { backgroundImage: `url(${JSON.stringify(l.thumbnail)})` } : undefined">
        <span v-if="!l.thumbnail">사진 없음</span>
      </div>
      <div class="pc-main">
        <div class="pc-top">
          <div class="pc-chips">
            <!--
              이름표 순서: 새 수집('N시간 전 첫 수집'), 색이 있는 이름표(신규, 가격 변동, 실거래, 주의, 관심, 문의함), 흐린 상태(별로, 버림, 마지막 수집 등),
              마지막에 같은 모양의 회색 정보 이름표(같은 자리 예전 매물, 유형, 방 구조, 무옵션, 경매 정보, 네이버 확인).
              유형을 모르는 매물('모름')은 유형 이름표를 두지 않는다. '봤음'은 이 카드를 띄우는 순간 늘 켜져서 두지 않고,
              지도의 올리면 보이는 글과 매물 창의 사진 구석에 ✓로 보인다(OverviewMap.vue).
            -->
            <ZoneBanner v-if="zoneBanner && l.zone" part="banner" :listing="l" :key-set="zoneKeySet" />
            <span v-if="liveCollected" class="chip chip-live" :title="firstSeenTitle(l.firstSeenAt)">{{ firstSeenLabel(l.firstSeenAt) }}</span>
            <span v-if="l.isNew" class="chip chip-new">신규</span>
            <!-- 바뀐 금액은 가격 바로 아래 줄에 쓴다(확인한 뒤에도 남는다). 여기에는 아직 확인하지 않은 변동의 이름표만 둔다. -->
            <span v-if="changeText" class="chip" :class="changeText.tone">{{ changeText.label }}</span>
            <span v-if="tradeChip && tradeChip.tone !== 'chip-muted'" class="chip trade-chip" :class="tradeChip.tone" :title="tradeChip.title">{{ tradeChip.text }}</span>
            <CountTooltip v-if="redev" :text="redev.tip" :max-width="480"><span class="chip redev-chip" :class="`chip-${redev.tone}`">{{ redev.label }}</span></CountTooltip>
            <CountTooltip v-for="c in ledger" :key="c.label" :text="c.tip" :max-width="520"><span class="chip" :class="`chip-${c.tone}`">{{ c.label }}</span></CountTooltip>
            <CountTooltip v-if="claims" :text="claims.tip" :max-width="520"><span class="chip" :class="`chip-${claims.tone}`">{{ claims.label }}</span></CountTooltip>
            <span v-if="l.auction?.share" class="chip chip-warn" title="지분 매각: 집이나 땅 전체가 아니라 일부 지분만 팝니다(다른 공유자가 있음). 땅만 파는 물건의 면적은 지분만큼입니다.">지분</span>
            <span v-if="l.auction?.mgmt" class="chip chip-warn" :title="`물건 비고: ${l.auction.mgmt.text}`">{{ l.auction.mgmt.label }}</span>
            <span v-if="l.similarToDiscarded" class="chip chip-warn">버림한 매물과 비슷</span>
            <span v-if="l.verdict === 'star'" class="chip chip-star">★ 관심</span>
            <span v-if="marks.contactedAt" class="chip chip-contact" :title="`${dateTime(marks.contactedAt)}에 문의함으로 표시`">📞 문의함</span>
            <span v-if="l.verdict === 'meh'" class="chip chip-muted">별로</span>
            <span v-if="l.relistedOf" class="chip chip-muted" :title="`원래 매물: ${l.relistedOf}`">재등록이라 숨김</span>
            <span v-else-if="l.verdict === 'discard'" class="chip chip-muted">버림</span>
            <span v-if="l.status === 'gone'" class="chip chip-muted">최근 조회에서 안 보임</span>
            <span v-if="staleAt" class="chip chip-muted" :title="staleTitle(l)">{{ staleLabel(staleAt) }}</span>
            <span v-if="similarCollected && l.sameSpotSince" class="chip chip-room" :title="sameSpotTitle(l)">{{ sameSpotLabel(l.sameSpotSince) }}</span>
            <span v-if="!room && kind !== 'unknown'" class="chip chip-kind" :class="kind" :title="l.buildingType ?? undefined">{{ KIND_LABEL[kind] }}</span>
            <span v-if="roomChip" class="chip chip-room">{{ roomChip }}</span>
            <span v-if="isNoOption(l)" class="chip chip-room" title="사이트가 준 옵션 목록이 비어 있거나 글에 '무옵션'이라고 적힌 집">무옵션</span>
            <span v-if="tradeChip && tradeChip.tone === 'chip-muted'" class="chip chip-room trade-chip" :title="tradeChip.title">{{ tradeChip.text }}</span>
            <span v-if="l.auction?.failed != null" class="chip chip-room">유찰 {{ l.auction.failed }}회</span>
            <span v-if="l.auction && l.auction.lots > 1" class="chip chip-room" title="같은 사건과 물건번호의 목록(토지, 호실)을 한 번에 매각">{{ l.auction.lots }}개 일괄매각</span>
            <CountTooltip v-if="loan" :text="loan.tip" :max-width="500">
              <span class="chip loan-chip"><span v-for="x in loan.lights" :key="x.id" class="loan" :class="x.state"><i class="ld" />{{ x.name }}</span><span v-if="loan.cap" class="loan-cap">주담대 {{ eokText(loan.cap) }}</span></span>
            </CountTooltip>
            <span
              v-if="seenNaver" class="chip chip-room"
              :title="`네이버 지도에서 이 매물이 든 동그라미를 눌러 목록을 본 마지막 시각: ${dateTime(seenNaver)} (크롬 확장이 기록)`"
            >{{ ago(seenNaver) }} 확인</span>
            <slot name="tags" />
          </div>
          <button v-if="!quiet" type="button" class="pc-close" title="이 카드 닫기" @click.stop="emit('close')">✕ 닫기</button>
        </div>

        <div class="pc-price num" :title="roomRange ? '이 곳 방 중 가장 싼 방 ~ 가장 비싼 방(보증금/월세)' : undefined">
          <b v-if="roomRange"><span class="pc-deal">월세</span>{{ roomRange }}</b>
          <template v-else>
            <b v-for="(p, i) in l.prices" :key="i"><span class="pc-deal">{{ dealName(p) }}</span>{{ priceAmount(p) }}</b>
            <b v-if="!l.prices.length">가격 모름</b>
          </template>
          <!-- 평수는 가격과 같이 보는 숫자라 가격 줄 끝에 한 번 붙인다(㎡는 아래 숫자 상자에 있다). -->
          <span v-if="!room && l.areaM2 != null" class="pc-size" :title="`${kind === 'land' ? '토지' : '전용'} ${l.areaM2}㎡`">{{ pyeong(l.areaM2) }}평</span>
          <small v-if="appraisal" :title="appraisal.title">감정가 {{ appraisal.amount }}의 {{ appraisal.rate }}%</small>
        </div>
        <!-- 마지막 가격 변동: 지도 글과 같은 문장으로, 확인한 뒤에도 남긴다. -->
        <div v-if="priceHistory" class="pc-change num" :class="priceHistory.tone" :title="`${priceHistory.when}에 바뀜`">
          <span v-for="t in priceHistory.lines" :key="t">{{ t }}</span>
          <small>{{ priceHistory.when }}</small>
        </div>

        <!-- 매달 드는 돈: 이름은 세 글자로, '월'과 '만'은 세로로 나란히 서게 칸을 나눈다. 관리비는 위 두 값에 더하지 않는다. -->
        <div v-if="converted || loanCost || fee" class="pc-monthly num">
          <CountTooltip v-if="converted" class="pc-mrow" :text="converted.tip" :max-width="520">
            <span class="pc-mlabel">환산시</span><span class="pc-mwol">월</span><b class="pc-mval">{{ converted.text }}</b>
          </CountTooltip>
          <CountTooltip v-if="loanCost" class="pc-mrow" :text="loanCost.tip" :max-width="520">
            <!-- 대출이 안 나오는 매물은 월세와 같은 금액이 나와 헷갈리므로 금액 대신 '안 됨'을 보인다(이유는 올리면 뜨는 글에 있다). -->
            <span class="pc-mlabel">대출시</span>
            <template v-if="loanCost.none"><span class="pc-mnote">소액이라 대출불가</span><b class="pc-mval" /></template>
            <template v-else><span class="pc-mwol">월</span><b class="pc-mval">{{ loanCost.text }}</b></template>
          </CountTooltip>
          <span v-if="fee" class="pc-mrow plain">
            <span class="pc-mlabel">관리비</span>
            <!-- 모르는 값은 '소액이라 대출불가'와 같은 자리, 같은 크기로 왼쪽부터 적는다. -->
            <template v-if="fee.known"><span class="pc-mwol">월</span><b class="pc-mval">{{ fee.text }}</b></template>
            <template v-else><span class="pc-mnote">{{ fee.text }}</span><b class="pc-mval" /></template>
          </span>
        </div>
      </div>
    </header>

    <div class="pc-info">
      <div class="pc-cells num">
        <template v-if="!room">
          <div class="pc-cell">
            <span class="pc-k">{{ kind === 'land' ? '토지 면적' : '전용 면적' }}</span>
            <span class="pc-v"><b>{{ l.areaM2 != null ? `${pyeong(l.areaM2)}평` : '?' }}</b><span>{{ l.areaM2 != null ? `${l.areaM2}㎡` : '면적 모름' }}</span></span>
          </div>
          <div v-if="!monthlyFirst" class="pc-cell" :title="third.title">
            <span class="pc-k">평당</span>
            <span class="pc-v"><b>{{ third.value }}</b></span>
          </div>
          <div v-if="kind !== 'land'" class="pc-cell">
            <span class="pc-k">층</span>
            <span class="pc-v"><b>{{ floor.value }}</b><span>{{ floor.sub }}</span></span>
          </div>
        </template>
        <div class="pc-cell">
          <span class="pc-k">{{ regionMode ? '지역' : '거리' }}</span>
          <span class="pc-v">
            <b>{{ regionMode ? scopeLabel : near ? distanceText(near.distance) : '?' }}</b>
            <span :title="near?.area.name">{{ regionMode ? (relation === 'selected' ? '선택한 지역' : '기본 목록 밖') : near ? near.area.name : '위치 모름' }}</span>
          </span>
        </div>
        <CountTooltip v-for="w in walks" :key="w.pin.id" class="pc-cell pc-walk" :text="walkTip" :max-width="460">
          <span class="pc-k">{{ w.pin.name }}까지 걸어서</span>
          <span class="pc-v"><b>{{ w.minutes }}분</b></span>
        </CountTooltip>
      </div>
      <div class="pc-facts">
        <span class="pc-fact"><span>주소</span> <b>{{ addressText }}</b></span>
        <button
          v-if="canLoadAddress" type="button" class="pc-addr-load" :disabled="dabangAddressBusy.has(l.id)"
          :title="dabangAddressErrors.get(l.id) ?? '다방에서 이 방의 지번 주소를 받아 옵니다(한 번 받으면 저장됩니다)'"
          @click.stop="loadDabangAddress(l.id)"
        >{{ dabangAddressBusy.has(l.id) ? '받는 중' : dabangAddressErrors.has(l.id) ? '다시 받기' : '주소 보기' }}</button>
        <span v-if="dabangAddressErrors.has(l.id)" class="pc-error">{{ dabangAddressErrors.get(l.id) }}</span>
        <span v-if="titleText" class="pc-fact" :title="l.title || undefined"><span>{{ l.auction ? '사건' : '이름' }}</span> <b>{{ titleText }}</b></span>
        <span v-for="f in facts" :key="f.label" class="pc-fact"><span>{{ f.label }}</span> <b>{{ f.value }}</b></span>
      </div>
    </div>

    <!-- 내 메모: 누르면 고친다. 비우고 저장하면 지운다. -->
    <div v-if="editingNote || marks.note" class="pc-note">
      <form v-if="editingNote" class="memo-edit" @click.stop @submit.prevent="commitNote">
        <input
          ref="noteInput" v-model="noteDraft" :maxlength="NOTE_MAX" aria-label="매물 메모" placeholder="예: 집주인 직접, 토요일 방문 예약"
          title="Enter로 저장, Esc로 취소, 비우고 저장하면 메모를 지웁니다" @keydown.esc.prevent="editingNote = false"
        />
        <button class="btn btn-sm btn-primary" type="submit">저장</button>
        <button class="btn btn-sm" type="button" @click="editingNote = false">취소</button>
      </form>
      <p v-else class="memo" :title="`${dateTime(l.noteAt ?? null)}에 남긴 메모, 누르면 고칩니다`" @click.stop="startNote">📝 {{ marks.note }}</p>
    </div>

    <div class="pc-links" @click.stop>
      <a v-for="s in siteLinks" :key="s.name" :href="s.url" target="_blank" rel="noopener" :title="`${s.name}에서 이 물건 보기`">{{ s.name }}</a>
      <a v-if="naver" :href="naver.url" target="_blank" rel="noopener" :title="naver.title">{{ plain(naver.label) }}</a>
      <a v-if="naverMap" :href="naverMap.url" target="_blank" rel="noopener" :title="naverMap.title">{{ plain(naverMap.label) }}</a>
      <a v-for="p in priceSites" :key="p.url" :href="p.url" target="_blank" rel="noopener" :title="p.title">{{ plain(p.label) }}</a>
      <a
        v-for="p in addressSites" :key="p.label" :href="p.url" target="_blank" rel="noopener" :title="p.title"
        @click="p.copy && copyText(p.copy)"
      >{{ plain(p.label) }}</a>
      <span class="pc-links-end">
        <button v-if="l.sourceShot" type="button" title="이 매물을 어디서 어떻게 모았는지" @click="emit('source')">출처 보기</button>
        <button type="button" title="사이트가 준 원래 값과 저장한 값 비교" @click="emit('raw')">원본 데이터</button>
      </span>
    </div>

    <div class="pc-actions" @click.stop>
      <button type="button" class="pc-open" title="원본 사이트에서 보기 (Enter)" @click="emit('open')">{{ SOURCE_LABEL[l.source] }} 열기</button>
      <button
        type="button" class="pc-quiet contact" :class="{ on: !!marks.contactedAt }" title="사이트에서 중개사에게 문의했으면 누르세요. 다시 누르면 풉니다."
        @click="setContacted(l, !marks.contactedAt)"
      ><span v-if="!marks.contactedAt" class="pc-ico" aria-hidden="true">📞</span>{{ marks.contactedAt ? '문의함 해제' : '문의함' }}</button>
      <button type="button" class="pc-quiet" :class="{ on: !!marks.note }" title="이 매물에 짧은 메모를 남깁니다" @click="startNote"><span class="pc-ico" aria-hidden="true">📝</span>메모</button>
      <!-- 그림은 모두 같은 크기의 이모지를 칸에 담아 글자와 가운데 높이를 맞춘다(★, ✕ 같은 기호 글자는 글꼴마다 앉는 높이가 달랐다). -->
      <div class="pc-verdict">
        <button type="button" :class="{ on: l.verdict === 'star', star: true }" title="관심 (S)" @click="emit('verdict', l.verdict === 'star' ? null : 'star')">
          <span v-if="l.verdict !== 'star'" class="pc-ico" aria-hidden="true">⭐</span>{{ l.verdict === 'star' ? '관심 해제' : '관심' }}
        </button>
        <button type="button" :class="{ on: l.verdict === 'meh' }" title="별로: 목록에 남기되 흐리게 맨 뒤로 (B)" @click="emit('verdict', l.verdict === 'meh' ? null : 'meh')">
          <span v-if="l.verdict !== 'meh'" class="pc-ico" aria-hidden="true">👎</span>{{ l.verdict === 'meh' ? '별로 해제' : '별로' }}
        </button>
        <button type="button" :class="{ on: l.verdict === 'discard' }" title="버림: 없어진 매물, 목록에서 숨김 (X)" @click="emit('verdict', l.verdict === 'discard' ? null : 'discard')">
          <span v-if="l.verdict !== 'discard'" class="pc-ico" aria-hidden="true">🗑️</span>{{ l.verdict === 'discard' ? '되돌리기' : '버림' }}
        </button>
      </div>
    </div>
  </article>

  <article
    v-else
    class="card" :class="{ selected, discarded: l.verdict === 'discard', meh: l.verdict === 'meh', gone: l.status === 'gone', 'no-thumb': noThumb }"
    @click="emit('select'), markSeen([l])"
  >
    <div v-if="!noThumb" class="thumb" :style="l.thumbnail ? { backgroundImage: `url(${JSON.stringify(l.thumbnail)})` } : undefined">
      <span v-if="!l.thumbnail" class="muted">사진 없음</span>
    </div>

    <div class="body">
      <div class="stats num">
        <div class="stat price" :title="roomRange ? '이 곳 방 중 가장 싼 방 ~ 가장 비싼 방(보증금/월세)' : undefined">
          <b v-if="roomRange"><span class="deal">월세</span>{{ roomRange }}</b>
          <template v-else>
            <b v-for="(p, i) in l.prices" :key="i"><span class="deal">{{ dealName(p) }}</span>{{ priceAmount(p) }}</b>
            <b v-if="!l.prices.length" class="muted">가격 모름</b>
          </template>
          <small v-if="appraisal" :title="appraisal.title">감정가 {{ appraisal.amount }}의 {{ appraisal.rate }}%</small>
          <CountTooltip v-if="converted" :text="converted.tip" :max-width="520"><small class="converted">환산 월 {{ converted.text }}</small></CountTooltip>
          <CountTooltip v-if="loanCost" :text="loanCost.tip" :max-width="520"><small class="converted">대출 시 월 {{ loanCost.text }}</small></CountTooltip>
        </div>
        <template v-if="!room">
          <div class="stat">
            <b>{{ l.areaM2 != null ? `${pyeong(l.areaM2)}평` : '?' }}</b>
            <small>{{ l.areaM2 != null ? `${kind === 'land' ? '토지' : '전용'} ${l.areaM2}㎡` : '면적 모름' }}</small>
          </div>
          <div class="stat" :title="third.title">
            <b>{{ third.value }}</b>
            <small>{{ third.label }}</small>
          </div>
          <div class="stat floor">
            <b>{{ kind === 'land' ? '' : floor.value }}</b>
            <small>{{ kind === 'land' ? '' : floor.sub }}</small>
          </div>
        </template>
        <div class="stat dist">
          <b>{{ regionMode ? scopeLabel : near ? distanceText(near.distance) : '?' }}</b>
          <small :title="near?.area.name">{{ regionMode ? (relation === 'selected' ? '선택한 지역' : '기본 목록 밖') : near ? near.area.name : '위치 모름' }}</small>
        </div>
        <CountTooltip v-if="walks.length" :text="walkTip" :max-width="460">
          <div v-if="walks.length === 1" class="stat walk">
            <b>{{ walks[0].minutes }}분</b>
            <small>{{ walks[0].pin.name }}까지</small>
          </div>
          <div v-else class="stat walk many">
            <span v-for="w in walks" :key="w.pin.id"><b>{{ w.minutes }}분</b><small>{{ w.pin.name }}</small></span>
          </div>
        </CountTooltip>
        <div v-if="expect?.length" class="expect">
          <div v-for="(e, i) in expect" :key="e.label" class="stat" :class="{ first: i === 0 }" :title="e.title">
            <b><span v-if="i === 0" class="deal">예상가</span>{{ manwon(e.price) }}</b>
            <small>{{ e.label }} {{ Math.round(e.rate) }}%{{ e.belowMin ? ', 최저가 아래' : '' }}</small>
          </div>
        </div>
      </div>

      <div class="tags">
        <ZoneBanner v-if="zoneBanner && l.zone" part="banner" :listing="l" :key-set="zoneKeySet" />
        <CountTooltip v-if="redev" :text="redev.tip" :max-width="480"><span class="chip redev-chip" :class="`chip-${redev.tone}`">{{ redev.label }}</span></CountTooltip>
        <CountTooltip v-for="c in ledger" :key="c.label" :text="c.tip" :max-width="520"><span class="chip" :class="`chip-${c.tone}`">{{ c.label }}</span></CountTooltip>
        <CountTooltip v-if="loan" :text="loan.tip" :max-width="500">
          <span class="chip loan-chip"><span v-for="x in loan.lights" :key="x.id" class="loan" :class="x.state"><i class="ld" />{{ x.name }}</span><span v-if="loan.cap" class="loan-cap">주담대 {{ eokText(loan.cap) }}</span></span>
        </CountTooltip>
        <span v-if="selected" class="selection-label">✓ 선택됨</span>
        <span v-if="liveCollected" class="chip chip-live" :title="firstSeenTitle(l.firstSeenAt)">{{ firstSeenLabel(l.firstSeenAt) }}</span>
        <span v-if="l.isNew" class="chip chip-new">신규</span>
        <span v-if="similarCollected && l.sameSpotSince" class="chip chip-room" :title="sameSpotTitle(l)">{{ sameSpotLabel(l.sameSpotSince) }}</span>
        <span v-if="staleAt" class="chip chip-muted" :title="staleTitle(l)">{{ staleLabel(staleAt) }}</span>
        <span v-if="marks.contactedAt" class="chip chip-contact" :title="`${dateTime(marks.contactedAt)}에 문의함으로 표시`">📞 문의함</span>
        <span v-else-if="marks.seen" class="chip chip-viewed" :title="`이 대시보드에서 ${dateTime(l.seenAt!)}에 눌러 봄`">봤음</span>
        <template v-if="changeText">
          <span class="chip" :class="changeText.tone">{{ changeText.label }}</span>
          <span class="change num">{{ changeText.detail }}</span>
        </template>
        <span v-if="tradeChip" class="chip trade-chip" :class="tradeChip.tone" :title="tradeChip.title">{{ tradeChip.text }}</span>
        <span v-if="l.verdict === 'star'" class="chip chip-star">★ 관심</span>
        <span v-else-if="l.verdict === 'meh'" class="chip chip-muted">별로</span>
        <span v-if="l.relistedOf" class="chip chip-muted" :title="`원래 매물: ${l.relistedOf}`">재등록이라 숨김</span>
        <span v-else-if="l.verdict === 'discard'" class="chip chip-muted">버림</span>
        <span v-if="l.similarToDiscarded" class="chip chip-warn">버림한 매물과 비슷</span>
        <span v-if="l.status === 'gone'" class="chip chip-muted">최근 조회에서 안 보임</span>
        <span
          v-if="seenNaver" class="chip chip-seen"
          :title="`네이버 지도에서 이 매물이 든 동그라미를 눌러 목록을 본 마지막 시각: ${dateTime(seenNaver)} (크롬 확장이 기록)`"
        >네이버에서 {{ ago(seenNaver) }} 봄</span>
        <span v-if="!room" class="chip chip-kind" :class="kind" :title="l.buildingType ?? undefined">{{ KIND_LABEL[kind] }}</span>
        <span v-if="roomChip" class="chip chip-room">{{ roomChip }}</span>
        <span v-if="isNoOption(l)" class="chip chip-seen" title="사이트가 준 옵션 목록이 비어 있거나 글에 '무옵션'이라고 적힌 집">무옵션</span>
        <span v-if="l.auction?.failed != null" class="chip chip-room">유찰 {{ l.auction.failed }}회</span>
        <span v-if="l.auction && l.auction.lots > 1" class="chip chip-room" title="같은 사건과 물건번호의 목록(토지, 호실)을 한 번에 매각">{{ l.auction.lots }}개 일괄매각</span>
        <span v-if="l.auction?.share" class="chip chip-warn" title="지분 매각: 집이나 땅 전체가 아니라 일부 지분만 팝니다(다른 공유자가 있음). 땅만 파는 물건의 면적은 지분만큼입니다.">지분</span>
        <CountTooltip v-if="claims" :text="claims.tip" :max-width="520"><span class="chip" :class="`chip-${claims.tone}`">{{ claims.label }}</span></CountTooltip>
        <span v-if="l.auction?.mgmt" class="chip chip-warn" :title="`물건 비고: ${l.auction.mgmt.text}`">{{ l.auction.mgmt.label }}</span>
        <slot name="tags" />
        <span v-if="titleText" class="title" :title="l.title || undefined">{{ titleText }}</span>
        <span class="source muted">{{ SOURCE_LABEL[l.source] }}</span>
      </div>

      <div class="meta muted">
        <!-- 내 메모: 주소 줄 위에 한 줄로 보이고 누르면 고친다. 비우고 저장하면 지운다. -->
        <form v-if="editingNote" class="memo-edit" @click.stop @submit.prevent="commitNote">
          <input
            ref="noteInput" v-model="noteDraft" :maxlength="NOTE_MAX" aria-label="매물 메모" placeholder="예: 집주인 직접, 토요일 방문 예약"
            title="Enter로 저장, Esc로 취소, 비우고 저장하면 메모를 지웁니다" @keydown.esc.prevent="editingNote = false"
          />
          <button class="btn btn-sm btn-primary" type="submit">저장</button>
          <button class="btn btn-sm" type="button" @click="editingNote = false">취소</button>
        </form>
        <p v-else-if="marks.note" class="memo" :title="`${dateTime(l.noteAt ?? null)}에 남긴 메모, 누르면 고칩니다`" @click.stop="startNote">📝 {{ marks.note }}</p>
        <span class="addr">{{ addressText }}</span>
        <button
          v-if="canLoadAddress" type="button" class="btn btn-ghost btn-sm addr-load" :disabled="dabangAddressBusy.has(l.id)"
          :title="dabangAddressErrors.get(l.id) ?? '다방에서 이 방의 지번 주소를 받아 옵니다(한 번 받으면 저장됩니다)'"
          @click.stop="loadDabangAddress(l.id)"
        >{{ dabangAddressBusy.has(l.id) ? '받는 중' : dabangAddressErrors.has(l.id) ? '다시 받기' : '주소 보기' }}</button>
        <span v-if="dabangAddressErrors.has(l.id)" class="addr-error">{{ dabangAddressErrors.get(l.id) }}</span>
        <span v-for="x in extras" :key="x">{{ x }}</span>
      </div>

      <div class="more" @click.stop>
        <button v-if="l.sourceShot" class="btn btn-ghost btn-sm" title="이 매물을 어디서 어떻게 모았는지" @click="emit('source')">출처 보기</button>
        <button class="btn btn-ghost btn-sm" title="사이트가 준 원래 값과 저장한 값 비교" @click="emit('raw')">원본 데이터</button>
      </div>
    </div>

    <!-- 다른 사이트로 가는 링크는 '원본 열기' 단추 줄 바로 위에 한 줄로 둔다. -->
    <div class="links" @click.stop>
      <a
        v-for="s in siteLinks" :key="s.name" class="btn btn-sm site-link" :href="s.url" target="_blank" rel="noopener"
        :title="`${s.name}에서 이 물건 보기`"
      >{{ s.name }} ↗</a>
      <a v-if="naver" class="btn btn-ghost btn-sm" :href="naver.url" target="_blank" rel="noopener" :title="naver.title">{{ naver.label }}</a>
      <a v-if="naverMap" class="btn btn-ghost btn-sm" :href="naverMap.url" target="_blank" rel="noopener" :title="naverMap.title">{{ naverMap.label }}</a>
      <a
        v-for="p in priceSites" :key="p.url" class="btn btn-ghost btn-sm" :href="p.url" target="_blank" rel="noopener"
        :title="p.title"
      >{{ p.label }}</a>
      <a
        v-for="p in addressSites" :key="p.label" class="btn btn-ghost btn-sm" :href="p.url" target="_blank" rel="noopener"
        :title="p.title" @click="p.copy && copyText(p.copy)"
      >{{ p.label }}</a>
    </div>

    <div class="actions" @click.stop>
      <button class="btn btn-primary btn-sm" title="원본 사이트에서 보기 (Enter)" @click="emit('open')">원본 열기</button>
      <button
        class="btn btn-sm contact" :class="{ on: !!marks.contactedAt }" title="사이트에서 중개사에게 문의했으면 누르세요. 다시 누르면 풉니다."
        @click="setContacted(l, !marks.contactedAt)"
      >
        {{ marks.contactedAt ? '문의함 해제' : '📞 문의함' }}
      </button>
      <button class="btn btn-sm" :class="{ memoed: !!marks.note }" title="이 매물에 짧은 메모를 남깁니다" @click="startNote">📝 메모</button>
      <button class="btn btn-sm" :class="{ on: l.verdict === 'star' }" title="관심 (S)" @click="emit('verdict', l.verdict === 'star' ? null : 'star')">
        {{ l.verdict === 'star' ? '관심 해제' : '★ 관심' }}
      </button>
      <button
        class="btn btn-sm" :class="{ on: l.verdict === 'meh' }" title="별로: 목록에 남기되 흐리게 맨 뒤로 (B)"
        @click="emit('verdict', l.verdict === 'meh' ? null : 'meh')"
      >
        {{ l.verdict === 'meh' ? '별로 해제' : '별로' }}
      </button>
      <button class="btn btn-sm" title="버림: 없어진 매물, 목록에서 숨김 (X)" @click="emit('verdict', l.verdict === 'discard' ? null : 'discard')">
        {{ l.verdict === 'discard' ? '되돌리기' : '✕ 버림' }}
      </button>
    </div>
  </article>
</template>

<style scoped>
.selection-label { display: none; }
/*
 * 넓으면 오른쪽 위에 다른 사이트 링크 줄, 그 아래 버튼 한 줄, 맨 아래 작은 버튼들.
 * 좁으면(지도 옆 목록) 주소 줄 아래에 다른 사이트 링크 줄, 그 아래 맨 밑에 버튼 한 줄을 둔다.
 */
.card {
  display: grid; gap: 6px 16px; align-items: start;
  grid-template-columns: 112px minmax(0, 1fr) auto;
  grid-template-areas:
    'thumb stats links'
    'thumb tags  actions'
    'thumb meta  more';
  padding: 12px 14px; background: var(--surface);
  border: 1px solid var(--line); border-radius: var(--radius);
}
.card.no-thumb {
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-areas:
    'stats links'
    'tags  actions'
    'meta  more';
}
.card:hover { border-color: var(--line-strong); }
.card.selected { border-color: var(--ink); box-shadow: 0 0 0 2px var(--ink) inset; }
.card.discarded, .card.gone { opacity: .72; }
.card.meh:not(.selected) { opacity: .55; }
.thumb {
  grid-area: thumb;
  width: 112px; height: 84px; border-radius: 8px; background: var(--surface-2) center/cover no-repeat;
  display: grid; place-items: center; font-size: 12px;
}
.body { display: contents; }
.stats { grid-area: stats; }
.tags { grid-area: tags; }
.meta { grid-area: meta; }
.more { grid-area: more; }
/* 작은 버튼 줄(출처 보기, 원본 데이터)은 마우스를 올리거나 고른 카드에서만 보인다. 자리는 그대로 둔다. */
.card:not(:hover):not(:focus-within):not(.selected) .more { visibility: hidden; }
/* 다른 사이트로 가는 링크 줄(경매 사이트, 네이버, KB부동산, 호갱노노, 집품, 부동산플래닛)은 버튼 줄 바로 위에 늘 보인다. */
.links { grid-area: links; }
.actions { grid-area: actions; }

/* 숫자 줄: 칸 너비를 정해 두어 카드끼리 같은 자리에 같은 값이 온다(값이 길면 그 칸만 늘어남). */
.stats { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 6px 16px; }
.stat { display: grid; grid-template-columns: minmax(0, 1fr); flex: none; min-width: 72px; line-height: 1.3; }
.stat b { font-size: 18px; font-weight: 800; letter-spacing: -0.01em; white-space: nowrap; }
.stat small { min-height: 1.3em; max-width: 100%; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stat.price { min-width: 160px; }
.stat.price b { font-size: 20px; }
.deal { margin-right: 5px; font-size: 13px; font-weight: 700; color: var(--muted); }
.stat small.converted { color: var(--ink-2); font-weight: 700; }
.stat.floor { min-width: 52px; }
.stat.dist { width: 80px; }
.stat.floor b, .stat.dist b { font-weight: 700; color: var(--ink-2); }
.stat.walk { min-width: 56px; cursor: help; }
.stat.walk b { color: #5235b5; }
/* 핀이 여럿이면 핀마다 한 줄('27분 회사')로 쌓는다 */
.stat.walk.many span { display: flex; align-items: baseline; gap: 4px; }
.stat.walk.many b { font-size: 15px; }
/* 경매 탭 예상 낙찰가: 숫자 줄 아래 같은 모양(큰 숫자, 아래 작은 설명)의 둘째 줄. 첫 칸은 가격 칸과 같은 너비라 설명이 길면 칸 안에서 줄을 바꾼다. */
.expect { flex: 1 0 100%; display: flex; flex-wrap: wrap; align-items: flex-start; gap: 6px 16px; }
.expect .stat.first { width: 160px; }
.expect .stat b { font-size: 17px; color: var(--ink-2); }
.expect .stat small { white-space: normal; overflow: visible; }

.tags { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; min-width: 0; }
.trade-chip { cursor: help; }
/* 대출 신호등: 초록 가격과 집 조건 맞음, 노랑 확인 필요, 빨강 안 됨 */
.loan-chip { gap: 8px; background: var(--surface-2); color: var(--ink-2); font-weight: 600; }
.loan { display: inline-flex; align-items: center; gap: 4px; }
.ld { width: 8px; height: 8px; border-radius: 50%; background: #adb5bd; }
.loan.ok .ld { background: #2f9e44; }
.loan.maybe .ld { background: #f59f00; }
.loan.no .ld { background: #e03131; }
.loan.no { color: var(--muted); }
.loan-cap { color: var(--ink-2); }
.chip-room { background: var(--surface-2); color: var(--ink-2); }
.change { font-size: 13px; color: var(--ink-2); }
.title { flex: 1 1 0; min-width: 6em; margin-left: 4px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.source { margin-left: auto; font-size: 13px; font-weight: 600; }
.meta { display: flex; flex-wrap: wrap; gap: 0 14px; font-size: 13px; }
.meta .addr-load { min-height: 0; padding: 0 6px; margin-left: -10px; font-size: 12px; line-height: 1.6; }
.meta .addr-error { color: var(--new); }

.more, .links { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 2px; }
.more .btn, .links .btn { min-height: 30px; padding: 0 8px; font-size: 13px; color: var(--muted); font-weight: 600; }
.links .site-link { margin-right: 4px; padding: 0 10px; color: var(--accent); font-weight: 700; }
.actions { display: flex; justify-content: flex-end; gap: 6px; }
.actions .on { background: var(--star-soft); border-color: var(--star); }
.actions .contact.on { background: var(--contact-soft); border-color: var(--contact); }
.actions .memoed { border-color: var(--star); }
/* 내 메모: 주소 줄 칸 맨 위에 한 줄(칸 너비를 다 쓴다) */
.memo {
  flex: 1 0 100%; margin: 0 0 2px; padding: 3px 10px; border-left: 3px solid var(--star); border-radius: 4px;
  background: var(--star-soft); color: var(--ink-2); font-size: 13px; cursor: text; overflow-wrap: anywhere;
}
.memo-edit { flex: 1 0 100%; display: flex; gap: 6px; align-items: center; margin-bottom: 2px; }
.memo-edit input {
  flex: 1; min-width: 0; min-height: 34px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 8px;
  background: var(--surface); color: var(--ink); font: inherit; font-size: 14px;
}
/*
 * 목록 칸 너비에 맞춘다(매물 탭과 경매 탭은 지도 옆이라 좁다). 버튼을 세로로 쌓으면 카드가 버튼 높이만큼 길어져서,
 * 버튼은 주소 줄 아래 맨 밑에 한 줄로 두고(넘치면 다음 줄), 그 바로 위에 다른 사이트 링크 줄을 둔다.
 * 작은 버튼들(출처 보기, 원본 데이터)은 넓을 때처럼 주소 줄 오른쪽에 둔다.
 */
@container (max-width: 1060px) {
  .card {
    grid-template-columns: 112px minmax(0, 1fr) auto;
    grid-template-areas:
      'thumb stats   stats'
      'thumb tags    tags'
      'thumb meta    more'
      'thumb links   links'
      'thumb actions actions';
  }
  .card.no-thumb {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'stats   stats'
      'tags    tags'
      'meta    more'
      'links   links'
      'actions actions';
  }
  .actions { flex-wrap: nowrap; justify-content: flex-start; }
  /* 링크 글자를 아래 버튼의 왼쪽 끝에 맞춘다(링크 단추의 안쪽 여백만큼 당김). */
  .links { justify-content: flex-start; margin-left: -8px; }
}
/* 더 좁으면 사진은 숫자 줄 옆에만 두고, 주소와 버튼은 카드 너비를 다 쓴다. 숫자 칸도 조금 좁힌다. */
@container (max-width: 780px) {
  .card {
    grid-template-columns: 88px minmax(0, 1fr);
    grid-template-areas: 'thumb stats' 'thumb tags' 'meta meta' 'links links' 'actions actions' 'more more';
  }
  .card.no-thumb { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'stats' 'tags' 'meta' 'links' 'actions' 'more'; }
  .thumb { width: 88px; height: 66px; }
  .stats { column-gap: 14px; }
  .stat { min-width: 64px; }
  .stat.price { min-width: 136px; }
  .stat.floor { min-width: 44px; }
  .stat.dist { width: 72px; }
  /* 버튼 여섯 개를 한 줄에 두고, 자리가 모자라면 버튼 안쪽 여백부터 줄인다. */
  .actions { display: flex; flex-wrap: nowrap; justify-content: flex-start; }
  .actions .btn { flex: 1 1 auto; min-width: 0; overflow: hidden; }
  .more { justify-content: flex-start; margin-left: -8px; }
}
@container (max-width: 480px) {
  .card { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'thumb' 'stats' 'tags' 'meta' 'links' 'actions' 'more'; }
  .thumb { width: 100%; height: 160px; }
}

/*
 * ---------- 고른 매물 카드(picked) ----------
 * 짙은 머리(사진, 이름표, 가격, 매달 드는 돈) 아래에 숫자 상자, 링크 줄, 단추 줄을 둔다.
 * 뿌리 이름이 .card가 아니라서 화면 디자인 층(workspace.css)의 카드 규칙은 닿지 않는다.
 */
.pcard {
  display: flex; flex-direction: column; overflow: hidden;
  border: 1px solid #c9d4e3; border-radius: 14px; background: #fff; color: var(--ink);
  box-shadow: 0 2px 10px rgba(29, 44, 67, .08); font-size: 13px; line-height: 1.55;
}
.pcard.discarded, .pcard.gone { opacity: .8; }

/* 머리는 어두운 바탕이라 이름표가 쓰는 색 값을 밝게 바꾼다. */
.pc-head {
  --ink: #f7faff; --ink-2: #e0e8f4; --muted: #bccbe0; --line: #476181; --line-strong: #6380a3;
  --surface: #2c4666; --surface-2: #38516f; --accent: #d5e6ff; --accent-soft: #365575;
  --seen: #d7e5fa; --seen-soft: #3b5577; --down: #c0ebd4; --down-soft: #2d514a; --up: #f3d8b8; --up-soft: #594736;
  --star: #ffe3a3; --star-soft: #5a4a2d;
  display: flex; gap: 16px; padding: 12px 14px; background: #213956; color: #f7faff;
}
.pc-thumb {
  position: relative;
  flex: none; width: 168px; min-height: 126px; border-radius: 10px; background: #38516f center/cover no-repeat;
  display: grid; place-items: center; font-size: 12px; color: #bccbe0;
}
.pc-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.pc-top { display: flex; align-items: flex-start; gap: 8px; }
.pc-chips { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-height: 28px; }
.pc-chips :deep(.chip) { padding: 3px 8px; font-size: 12px; }
/* 짙은 머리용 이름표 색. 밝은 머리(quiet)에는 걸지 않아 다른 목록과 같은 이름표 색이 그대로 나온다. */
.pcard:not(.quiet) .pc-chips :deep(.chip.chip-new) { background: #623d51; color: #ffdbe2; }
.pcard:not(.quiet) .pc-chips :deep(.chip.chip-kind), .pcard:not(.quiet) .pc-chips :deep(.chip.chip-room), .pcard:not(.quiet) .pc-chips :deep(.chip.chip-muted) { background: #38516f; color: #e5edf8; }
.pcard:not(.quiet) .pc-chips :deep(.chip.chip-danger) { background: #e03131; color: #fff; }
/* 주의 이름표(근생 섞인 건물 등)는 금색인 관심 이름표와 헷갈리지 않게 주황빛 붉은색으로 둔다. */
.pcard:not(.quiet) .pc-chips :deep(.chip.chip-warn) { background: #6e3b2c; color: #ffd2bd; }
.pc-chips .change { font-size: 12px; }
.pcard:not(.quiet) .pc-chips .change { color: #e0e8f4; }
.pc-close {
  flex: none; min-height: 28px; padding: 0 8px; border: 0; border-radius: 7px; background: transparent;
  font-size: 13px; font-weight: 600; color: #cedcf0; white-space: nowrap;
}
.pc-close:hover { background: #38516f; color: #fff; }

.pc-price { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 18px; }
.pc-price b { font-size: 30px; font-weight: 800; line-height: 36px; letter-spacing: -.035em; white-space: nowrap; }
.pc-deal { margin-right: 8px; font-size: 14px; font-weight: 700; letter-spacing: 0; color: #e0e8f4; }
/* 평수 라벨: 가격 숫자와 한 덩어리로 읽히지 않게 테두리 있는 칸에 담아 가격 줄 가운데 높이에 둔다. */
.pc-price { align-items: center; }
.pc-size {
  padding: 0 10px; border: 1px solid #6380a3; border-radius: 8px; background: #2c4666;
  font-size: 16px; font-weight: 700; line-height: 28px; color: #f7faff; white-space: nowrap;
  /* 숫자는 줄 높이의 가운데보다 조금 위에 앉아서, 칸을 줄 가운데에 두면 내려가 보인다. 숫자 높이의 가운데에 맞게 살짝 올린다. */
  transform: translateY(-2px);
}
.pc-price small { flex: 1 0 100%; font-size: 12px; color: #bccbe0; }
.pc-change { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 12px; margin-top: -2px; font-size: 13px; font-weight: 600; line-height: 20px; color: #e0e8f4; }
.pc-change.down { color: #9fe0bb; }
.pc-change.up { color: #f6c79a; }
.pc-change small { font-size: 12px; font-weight: 500; color: #bccbe0; }

.pc-monthly { display: table; align-self: flex-start; border-spacing: 0; }
.pc-monthly :deep(.pc-mrow) { display: table-row; line-height: 21px; }
.pc-monthly .pc-mrow.plain { cursor: default; }
.pc-mlabel { display: table-cell; padding-right: 12px; font-size: 13px; color: #bccbe0; white-space: nowrap; }
.pc-mwol { display: table-cell; padding-right: 5px; font-size: 15px; font-weight: 700; }
.pc-mval { display: table-cell; font-size: 15px; font-weight: 700; text-align: right; white-space: nowrap; }
/* 금액 대신 적는 글('소액이라 대출불가'): '월' 칸에서 시작해 옆 칸 위로 넘쳐 흐르게 해서, 다른 줄의 숫자 칸 폭을 넓히지 않는다. */
.pc-mnote { display: table-cell; max-width: 0; overflow: visible; font-size: 13px; font-weight: 600; color: #ffe3a3; white-space: nowrap; }

/* 숫자 상자: 칸 사이는 선으로 가르고, 좁아져 줄이 바뀌어도 바깥쪽 선은 상자 밖으로 잘려 안 보인다. */
.pc-info { margin: 12px 14px 0; overflow: hidden; border: 1px solid #dbe3ee; border-radius: 10px; background: #f3f6fb; }
.pc-cells { display: flex; flex-wrap: wrap; overflow: hidden; }
.pc-cells :deep(.pc-cell) {
  flex: 1 1 auto; display: block; margin: -1px 0 0 -1px; padding: 8px 14px 9px;
  border-left: 1px solid #dbe3ee; border-top: 1px solid #dbe3ee;
}
.pc-k { display: block; font-size: 12px; line-height: 18px; color: #5f6e85; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pc-v { display: flex; align-items: baseline; gap: 5px; line-height: 24px; white-space: nowrap; }
.pc-v b { font-size: 17px; font-weight: 700; letter-spacing: -.02em; }
.pc-v span { min-width: 0; font-size: 12px; color: #5f6e85; overflow: hidden; text-overflow: ellipsis; }
.pc-walk .pc-v b { color: #5235b5; }
.pc-facts {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 18px; padding: 8px 14px 9px;
  border-top: 1px solid #dbe3ee; line-height: 20px; color: #5f6e85;
}
.pc-fact b { font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
.pc-addr-load {
  margin-left: -10px; padding: 0 6px; border: 0; border-radius: 6px; background: transparent;
  font-size: 12px; font-weight: 600; line-height: 20px; color: var(--accent); text-decoration: underline; text-underline-offset: 3px;
}
.pc-error { color: var(--new); }

.pc-note { display: flex; padding: 10px 14px 0; }
.pc-note .memo { margin: 0; }
.pc-note .memo-edit { margin: 0; }

/* 다른 사이트로 가는 링크: 단추가 아니라 밑줄 그은 글자 */
.pc-links { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 16px; padding: 12px 16px; }
.pc-links a, .pc-links button {
  padding: 0; border: 0; background: transparent; font-size: 13px; font-weight: 600; line-height: 20px; white-space: nowrap;
  text-decoration: underline; text-decoration-color: #b9c6d9; text-underline-offset: 4px;
}
.pc-links a { color: var(--accent); }
.pc-links button { color: var(--ink-2); }
.pc-links a:hover, .pc-links button:hover { text-decoration-color: currentColor; }
.pc-links-end { margin-left: auto; display: inline-flex; gap: 16px; }

/* 단추 줄: 채운 단추는 여는 단추 하나, 문의함과 메모는 테두리 없이, 관심과 별로와 버림은 오른쪽 끝에 한 묶음 */
.pc-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 12px 14px; border-top: 1px solid var(--line); }
.pc-actions button { display: inline-flex; align-items: center; gap: 5px; font-size: 14px; font-weight: 600; line-height: 1; white-space: nowrap; }
.pc-ico { display: inline-grid; place-items: center; width: 16px; height: 16px; font-size: 14px; line-height: 1; }
.pc-open {
  min-height: 38px; margin-right: 8px; padding: 0 18px; border: 1px solid #213956; border-radius: 9px;
  background: #213956; color: #f7faff; font-weight: 700 !important;
}
.pc-open:hover { border-color: #304e72; background: #304e72; color: #fff; }
.pc-quiet { min-height: 38px; padding: 0 12px; border: 1px solid transparent; border-radius: 9px; background: transparent; color: var(--ink-2); }
.pc-quiet:hover { background: var(--surface-2); }
.pc-quiet.on { border-color: var(--star); background: var(--star-soft); }
.pc-quiet.contact.on { border-color: var(--contact); background: var(--contact-soft); }
.pc-verdict { margin-left: auto; display: inline-flex; gap: 2px; padding: 2px; border: 1px solid #dbe3ee; border-radius: 9px; background: #f3f6fb; }
.pc-verdict button { min-height: 32px; padding: 0 13px; border: 0; border-radius: 7px; background: transparent; color: var(--ink-2); }
.pc-verdict button:hover { background: #e4eaf3; }
.pc-verdict button.on { background: #fff; color: var(--ink); box-shadow: 0 0 0 1px var(--line-strong); }
.pc-verdict button.star.on { background: var(--star-soft); color: var(--star); box-shadow: 0 0 0 1px var(--star); }

/*
 * 묶음 목록의 나머지 매물(quiet): 고른 매물 카드와 같은 모양에 머리만 밝게 두어 고른 매물(짙은 머리)과 가른다. 닫기 단추는 없다.
 * 짙은 머리가 바꿔 둔 색 값(--ink 등)은 카드 바깥 값으로 되돌리고, 짙은 바탕용으로 밝게 칠한 글자는 밝은 바탕용 색으로 다시 칠한다.
 */
.pcard.quiet { box-shadow: none; cursor: pointer; }
.pcard.quiet:hover { border-color: #9fb0c8; }
.pcard.quiet .pc-head {
  --ink: inherit; --ink-2: inherit; --muted: inherit; --line: inherit; --line-strong: inherit;
  --surface: inherit; --surface-2: inherit; --accent: inherit; --accent-soft: inherit;
  --seen: inherit; --seen-soft: inherit; --down: inherit; --down-soft: inherit; --up: inherit; --up-soft: inherit;
  --star: inherit; --star-soft: inherit;
  background: #fff; color: var(--ink);
}
.pcard.quiet .pc-thumb { background-color: #dfe5ea; color: #5f6e85; }
.pcard.quiet .pc-deal, .pcard.quiet .pc-mlabel, .pcard.quiet .pc-price small, .pcard.quiet .pc-change small { color: #5f6e85; }
.pcard.quiet .pc-size { border-color: var(--line-strong); background: #fff; color: var(--ink); }
.pcard.quiet .pc-change { color: var(--ink-2); }
.pcard.quiet .pc-change.down { color: var(--down); }
.pcard.quiet .pc-change.up { color: var(--up); }
.pcard.quiet .pc-mnote { color: #8e650d; }

/* 좁은 칸: 사진을 줄이고, 더 좁으면 사진을 위로 올린다. 묶음 단추는 다음 줄 왼쪽으로 내려간다. */
@container (max-width: 620px) {
  .pc-thumb { width: 120px; min-height: 96px; }
  .pc-price b { font-size: 26px; line-height: 32px; }
  .pc-cells :deep(.pc-cell) { padding-inline: 11px; }
  .pc-actions { gap: 2px; padding-inline: 12px; }
  .pc-actions button { font-size: 13px; }
  .pc-open { margin-right: 4px; padding: 0 12px; }
  .pc-quiet { padding: 0 8px; }
  .pc-verdict button { padding: 0 9px; }
}
@container (max-width: 440px) {
  .pc-head { flex-direction: column; }
  .pc-thumb { width: 100%; height: 160px; }
}
</style>
