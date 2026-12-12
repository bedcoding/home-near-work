import { ref, shallowRef } from 'vue';
import type { ListingView } from '../../shared/types';
import { dateTime } from './format';

const MINUTE_MS = 60 * 1000;
export const DAY_MS = 24 * 60 * MINUTE_MS;
/** 사이트의 가장 최근 수집보다 이만큼 넘게 뒤처진 매물에 '마지막 수집' 이름표를 붙인다. */
const STALE_MS = 7 * DAY_MS;

/**
 * '새 수집'으로 치는 기준 시각(지금부터 24시간 전, 분 단위). App.vue가 상태와 목록을 받을 때마다 고친다.
 * 카드와 지도의 'N시간 전 첫 수집' 글자도 이 값으로 지금 시각을 내서, 분이 바뀔 때만 다시 그려진다.
 */
export const collectedSince = ref(0);

/** 사이트마다 가장 최근에 매물을 수집한 시각(ms, 그 사이트 매물의 lastSeenAt 중 가장 늦은 것). App.vue가 목록을 받을 때 채운다. */
export const siteLatest = shallowRef<ReadonlyMap<string, number>>(new Map());

/** 매물 목록에서 사이트마다 가장 늦은 lastSeenAt(ms)을 낸다. */
export function latestBySite(list: readonly ListingView[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of list) {
    const at = Date.parse(l.lastSeenAt);
    if (Number.isNaN(at)) continue;
    const before = out.get(l.source);
    if (before == null || at > before) out.set(l.source, at);
  }
  return out;
}

/** 두 사이트별 시각 모음이 같은지(같으면 카드를 다시 그리지 않게 이전 것을 그대로 둔다). */
export function sameLatest(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

/** 처음 수집한 지 하루가 안 된 매물의 이름표 글자: '방금 첫 수집', '12분 전 첫 수집', '3시간 전 첫 수집'. */
export function firstSeenLabel(iso: string, since = collectedSince.value): string {
  const minutes = Math.max(0, Math.floor((since + DAY_MS - Date.parse(iso)) / MINUTE_MS));
  if (minutes < 1) return '방금 첫 수집';
  if (minutes < 60) return `${minutes}분 전 첫 수집`;
  return `${Math.floor(minutes / 60)}시간 전 첫 수집`;
}

/** 첫 수집 이름표에 올리면 보이는 글 */
export const firstSeenTitle = (iso: string) => `${dateTime(iso)}에 처음 수집한 매물(같은 자리에 먼저 본 매물이 없음)`;

const monthDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

/** 같은 자리 예전 매물이 있는 새 매물의 이름표 글자: '11/20부터 있던 매물과 비슷' */
export const sameSpotLabel = (iso: string) => `${monthDay(iso)}부터 있던 매물과 비슷`;

/** 같은 자리 이름표에 올리면 보이는 글 */
export function sameSpotTitle(l: Pick<ListingView, 'firstSeenAt' | 'sameSpotSince'>) {
  return [
    `같은 사이트에서 같은 건물(건물을 모르면 약 10m 안의 같은 자리), 같은 층, 같은 면적, 같은 거래 유형의 매물을 ${dateTime(l.sameSpotSince ?? null)}에 처음 봤습니다.`,
    `다른 중개사가 같은 집을 또 올렸거나, 번호를 바꿔 다시 올렸거나, 같은 층의 비슷한 옆 호실일 수 있습니다.`,
    `이 매물은 ${dateTime(l.firstSeenAt)}에 처음 수집했지만 새 수집으로 강조하지 않습니다.`,
  ].join('\n');
}

/**
 * 사이트를 더 최근에 모았는데 이 매물은 일주일 넘게 다시 잡히지 않았으면 그 마지막 수집 시각. 아니면 null.
 * 이틀로 하면 조회 범위가 조금만 달라져도 피터팬 진행 중 매물 절반쯤에 붙어서, 오래 안 잡힌 매물만 골라내도록 일주일로 둔다.
 * 사이트 자체를 한동안 안 모은 경우는 모든 매물이 같이 오래되므로 표시하지 않는다(사이트별 탭의 '마지막으로 받음'으로 본다).
 * 네이버는 카드에 'N일 전 확인' 이름표가 늘 있어서, 최근 조회에서 안 보인 매물은 '최근 조회에서 안 보임'이 있어서 뺀다.
 */
export function staleSeenAt(l: Pick<ListingView, 'source' | 'status' | 'lastSeenAt'>, latest = siteLatest.value): string | null {
  if (l.status !== 'active' || l.source === 'naver') return null;
  const site = latest.get(l.source);
  const at = Date.parse(l.lastSeenAt);
  return site != null && !Number.isNaN(at) && site - at > STALE_MS ? l.lastSeenAt : null;
}

/** 마지막 수집 이름표 글자: '마지막 수집 11/28' */
export const staleLabel = (iso: string) => `마지막 수집 ${monthDay(iso)}`;

/** 마지막 수집 이름표에 올리면 보이는 글 */
export function staleTitle(l: Pick<ListingView, 'source' | 'lastSeenAt'>, latest = siteLatest.value) {
  const site = latest.get(l.source);
  return [
    `이 사이트는 ${site != null ? dateTime(new Date(site).toISOString()) : '-'}에도 모았는데, 이 매물은 ${dateTime(l.lastSeenAt)} 뒤로 다시 수집되지 않았습니다.`,
    '그 뒤 조회가 이 자리를 돌지 않았거나(조회 범위, 가격 조건) 매물이 내려갔을 수 있습니다.',
  ].join('\n');
}
