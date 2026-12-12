import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DAY_MS, firstSeenLabel, latestBySite, sameLatest, sameSpotLabel, staleLabel, staleSeenAt,
} from '../web/src/freshness.ts';

// 카드와 지도의 새 수집, 같은 자리, 마지막 수집 이름표가 쓰는 계산. 시각은 모두 꾸며 낸 값이다.
const NOW = Date.parse('2026-11-13T09:00:00.000Z');
const SINCE = NOW - DAY_MS;
const before = (ms) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test('첫 수집 이름표는 분과 시간으로 처음 수집한 때를 쓴다', () => {
  assert.equal(firstSeenLabel(before(20 * 1000), SINCE), '방금 첫 수집');
  assert.equal(firstSeenLabel(before(12 * MINUTE), SINCE), '12분 전 첫 수집');
  assert.equal(firstSeenLabel(before(59 * MINUTE), SINCE), '59분 전 첫 수집');
  assert.equal(firstSeenLabel(before(3 * HOUR + 40 * MINUTE), SINCE), '3시간 전 첫 수집');
  assert.equal(firstSeenLabel(before(23 * HOUR + 59 * MINUTE), SINCE), '23시간 전 첫 수집');
  assert.equal(firstSeenLabel(new Date(NOW + MINUTE).toISOString(), SINCE), '방금 첫 수집', '시계가 조금 어긋나도 음수를 쓰지 않는다');
});

test('같은 자리와 마지막 수집 이름표는 한국 날짜를 월/일로 쓴다', () => {
  // 한국 시각 11월 20일 오전 1시(UTC로는 19일)
  const iso = '2026-11-19T16:00:00.000Z';
  const md = (() => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}`; })();
  assert.equal(sameSpotLabel(iso), `${md}부터 있던 매물과 비슷`);
  assert.equal(staleLabel(iso), `마지막 수집 ${md}`);
});

test('마지막 수집은 사이트를 더 최근에 모았는데 일주일 넘게 안 잡힌 매물에만 붙인다', () => {
  const rows = [
    { source: 'dabang', status: 'active', lastSeenAt: before(HOUR) },
    { source: 'dabang', status: 'active', lastSeenAt: before(7 * DAY_MS + 2 * HOUR) },
    { source: 'dabang', status: 'active', lastSeenAt: before(7 * DAY_MS) },
    { source: 'dabang', status: 'active', lastSeenAt: before(3 * DAY_MS) },
    { source: 'dabang', status: 'gone', lastSeenAt: before(5 * DAY_MS) },
    { source: 'naver', status: 'active', lastSeenAt: before(HOUR) },
    { source: 'naver', status: 'active', lastSeenAt: before(5 * DAY_MS) },
    { source: 'ziptoss', status: 'active', lastSeenAt: before(9 * DAY_MS) },
    { source: 'ziptoss', status: 'active', lastSeenAt: before(9 * DAY_MS + HOUR) },
    { source: 'ziptoss', status: 'active', lastSeenAt: 'not-a-date' },
  ];
  const latest = latestBySite(rows);
  assert.equal(latest.get('dabang'), NOW - HOUR);
  assert.equal(latest.get('ziptoss'), NOW - 9 * DAY_MS);
  assert.deepEqual(rows.map((r) => staleSeenAt(r, latest)), [
    null,
    rows[1].lastSeenAt, // 사이트의 가장 최근 수집보다 일주일 넘게 뒤처짐
    null, // 딱 일주일이 안 넘음
    null, // 이틀은 넘어도 일주일은 안 됨
    null, // 최근 조회에서 안 보인 매물은 따로 표시가 있다
    null, null, // 네이버는 'N일 전 확인' 이름표가 늘 있다
    null, null, // 사이트 자체를 한동안 안 모았으면 모두 같이 오래돼서 표시하지 않는다
    null,
  ]);
  assert.equal(staleSeenAt({ source: 'peterpanz', status: 'active', lastSeenAt: before(9 * DAY_MS) }, latest), null, '모르는 사이트');
});

test('사이트별 가장 최근 수집 시각이 같으면 같은 것으로 본다', () => {
  const a = new Map([['dabang', 1], ['naver', 2]]);
  assert.ok(sameLatest(a, new Map([['naver', 2], ['dabang', 1]])));
  assert.ok(!sameLatest(a, new Map([['dabang', 1], ['naver', 3]])));
  assert.ok(!sameLatest(a, new Map([['dabang', 1]])));
});
