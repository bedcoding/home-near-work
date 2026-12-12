import assert from 'node:assert/strict';
import test from 'node:test';
import { markRoomCards, stationReadLine, ZIPTOSS_LAZY_CHUNK, ZIPTOSS_STATION_PAGE_LIMIT } from '../server/ziptoss-page.ts';

// 브라우저 없이 시험하려고, 링크만 가진 작은 가짜 문서를 쓴다.
function withLinks(hrefs, run) {
  const links = hrefs.map((href) => {
    const attrs = new Map([['href', href]]);
    return { attrs, getAttribute: (name) => attrs.get(name) ?? null, setAttribute: (name, value) => attrs.set(name, String(value)) };
  });
  const previous = globalThis.document;
  globalThis.document = {
    querySelectorAll: (selector) => {
      assert.equal(selector, 'a[href*="/room/"]');
      return links.filter((link) => link.getAttribute('href').includes('/room/'));
    },
  };
  try {
    return { result: run(), marks: links.map((link) => link.attrs.get('data-hnw-id') ?? null) };
  } finally {
    globalThis.document = previous;
  }
}

test('매물 카드 링크의 열쇠로 매물 번호를 단다', () => {
  const list = [{ id: '101', key: 'a1b2c3' }, { id: '102', key: 'd4e5f6' }, { id: '103', key: '0abc12' }];
  const { result, marks } = withLinks(
    ['/map/역이름', '/room/a1b2c3', 'https://example.invalid/room/D4E5F6?from=list', '/room/a1b2c3', '/room/ffffff'],
    () => markRoomCards(list),
  );
  assert.equal(result, 2);
  // 같은 매물 링크가 또 나오면 처음 것에만 달고, 모르는 열쇠는 건드리지 않는다.
  assert.deepEqual(marks, [null, '101', '102', null, null]);
});

test('앞자리가 같은 더 긴 열쇠는 다른 매물로 본다', () => {
  const { result, marks } = withLinks(['/room/a1b2c3d', '/room/a1b2c3/photos'], () => markRoomCards([{ id: '101', key: 'a1b2c3' }]));
  assert.equal(result, 1);
  assert.deepEqual(marks, [null, '101']);
});

test('늦게 불러오는 조각 주소만 고른다', () => {
  const lazy = (path) => ZIPTOSS_LAZY_CHUNK.test(`https://example.invalid${path}`);
  assert.equal(lazy('/_next/static/chunks/4057.d1b11bdadeaad910.js'), true);
  assert.equal(lazy('/_next/static/chunks/812.0a1b2c3d4e5f6789.js?v=1'), true);
  // 처음부터 함께 오는 조각은 붙잡지 않는다.
  assert.equal(lazy('/_next/static/chunks/3104-7946e675654fd28d.js'), false);
  assert.equal(lazy('/_next/static/chunks/pages/_app-7da5d4d67fd2ad98.js'), false);
  assert.equal(lazy('/_next/static/chunks/webpack-2b4c978f79f68337.js'), false);
  assert.equal(lazy('/_next/static/chunks/framework-2fe4cb6473b20297.js'), false);
  assert.equal(lazy('/_next/static/css/921705b4fe2df73c.css'), false);
  assert.equal(lazy('/_next/static/chunks/4057.d1b11bdadeaad910.json'), false);
});

test('역 페이지 한 줄 기록', () => {
  assert.equal(ZIPTOSS_STATION_PAGE_LIMIT, 12);
  assert.equal(stationReadLine('가역', 12, 12, 12), '집토스: 가역 12건 읽음(역 페이지가 12건까지만 보여 줌)');
  assert.equal(stationReadLine('나역', 7, 7, 7), '집토스: 나역 7건 읽음');
  assert.equal(stationReadLine('다역', 0, 0, 0), '집토스: 다역 0건 읽음');
  assert.equal(
    stationReadLine('라역', 12, 11, 9),
    '집토스: 라역 11건 읽음(역 페이지가 12건까지만 보여 줌), 그중 2건은 화면 카드에서 찾지 못해 배지를 못 붙임',
  );
  assert.equal(
    stationReadLine('마역', 5, 5, 0),
    '집토스: 마역 5건 읽음, 화면 카드에서 하나도 찾지 못해 배지를 못 붙임(화면 구조가 바뀌었을 수 있음)',
  );
});
