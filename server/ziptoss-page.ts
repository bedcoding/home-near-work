// 집토스 화면(역 페이지 /map/역이름, 지도)을 다루는 도우미. 수집기(collectors/ziptoss.ts)와 시험이 함께 쓴다.

/**
 * 역 페이지가 담아 보내는 매물 수의 상한. 2026년 12월 초부터 역 페이지는 매물을 12건까지만 담는다(그전에는 50건까지).
 * 이만큼 오면 그 역 주변에 매물이 더 있어도 역 페이지로는 볼 수 없다.
 */
export const ZIPTOSS_STATION_PAGE_LIMIT = 12;

/**
 * 집토스 지도 화면이 지도 부품을 늦게 불러올 때 쓰는 스크립트 조각의 주소(/_next/static/chunks/숫자.해시.js).
 * 처음부터 함께 오는 조각은 '숫자-해시.js'나 '이름-해시.js' 꼴이라 여기에 걸리지 않는다.
 */
export const ZIPTOSS_LAZY_CHUNK = /\/_next\/static\/chunks\/\d+\.[0-9a-f]+\.js(?:[?#]|$)/;

/**
 * 화면의 매물 카드 링크(/room/<열쇠>)에 매물 번호(data-hnw-id)를 달아 배지를 붙일 자리를 정한다.
 * page.evaluate로 브라우저 안에서 돌리므로 바깥 함수나 변수를 쓰지 않는다. 표시를 단 매물 수를 돌려준다.
 */
export function markRoomCards(list: { id: string; key: string }[]): number {
  const byKey = new Map(list.map((it) => [it.key.toLowerCase(), it.id]));
  const marked = new Set<string>();
  for (const link of Array.from(document.querySelectorAll('a[href*="/room/"]'))) {
    const key = /\/room\/([0-9a-f]+)(?:[/?#]|$)/i.exec(link.getAttribute('href') ?? '')?.[1]?.toLowerCase();
    const id = key ? byKey.get(key) : undefined;
    // 같은 매물 링크가 둘 이상이면 처음 것에만 단다.
    if (!id || marked.has(id)) continue;
    link.setAttribute('data-hnw-id', id);
    marked.add(id);
  }
  return marked.size;
}

/** 역 페이지 한 곳을 읽은 결과를 조회 기록 한 줄로 만든다. received는 페이지가 담아 보낸 수, read는 그중 읽어 낸 수. */
export function stationReadLine(station: string, received: number, read: number, marked: number): string {
  const cap = received >= ZIPTOSS_STATION_PAGE_LIMIT ? `(역 페이지가 ${ZIPTOSS_STATION_PAGE_LIMIT}건까지만 보여 줌)` : '';
  // 카드에서 못 찾은 매물도 저장은 되고 화면에 배지만 안 붙는다. 그런 매물이 있을 때만 덧붙인다.
  const missing = read - marked;
  const note = missing <= 0 ? '' : marked === 0
    ? ', 화면 카드에서 하나도 찾지 못해 배지를 못 붙임(화면 구조가 바뀌었을 수 있음)'
    : `, 그중 ${missing}건은 화면 카드에서 찾지 못해 배지를 못 붙임`;
  return `집토스: ${station} ${read}건 읽음${cap}${note}`;
}
