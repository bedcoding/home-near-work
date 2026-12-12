import * as store from './db.js';
import { toNumber } from './collectors/types.js';
import { looksSimilar } from './identity.js';
import { parseLot, pnuOf } from './lots.js';
import { zonesLookup } from './redev-zones.js';
import { tradeComparer, type TradeMatch } from './trade-compare.js';
import { zigbangItemPage, zigbangThumb } from './zigbang-parse.js';
import { manwon } from '../shared/format.js';
import { RUN_FILES_PURGED_KEY, screenshotPurged } from './run-files.js';
import { kindOf } from '../shared/kinds.js';
import {
  isApartmentType, isDetachedHouseType, listingSection, NOTICE_SHORT, noticeSourcesOf, SEOUL, SEOUL_GUS, seniorInRemarks, seoulGuOf, type AptInfo, type AptRegistry, type AuctionResultSummary,
  type AuctionResultView, type AuctionSummaryKind, type CourtClaims, type LandZoneCheck, type LedgerHit, type ListingView, type NormalizedListing, type NoticeFacts, type NoticeView, type PlotZone,
  type PriceChangeType, type PriceOption, type RatioStats, type SeenRef, type SourceId, type TradeRef, type TrustDocRound, type TrustDocView,
} from '../shared/types.js';

type CourtRow = {
  boCd?: unknown;
  saNo?: unknown;
  jiwonNm?: unknown;
  srnSaNo?: unknown;
  maemulSer?: unknown;
  gamevalAmt?: unknown;
  yuchalCnt?: unknown;
  mulBigo?: unknown;
  convAddr?: unknown;
  pjbBuldList?: unknown;
  hjguSigu?: unknown;
  hjguDong?: unknown;
} | null | undefined;

const MGMT = /관리단|관리비|관리사무소|관리소장/;

/**
 * 물건 비고에 관리단이나 관리비 이야기가 있으면 이름표와 비고 전문(400자까지)을 준다. 없으면 null.
 * 이름표는 처음 나온 곳 근처 글자로 만든다: 관리비 또는 관리단, 처음 나온 신고 종류 낱말(유치권, 가압류, 배당요구, 체납, 미납, 연체), 뒤에 나온 금액(원 → '1,500만').
 */
export function mgmtNote(remark: unknown): { label: string; text: string } | null {
  const text = typeof remark === 'string' ? remark.replace(/\s+/g, ' ').trim() : '';
  const at = text.search(MGMT);
  if (at < 0) return null;
  const near = text.slice(Math.max(0, at - 40), at + 120);
  const what = /관리비/.test(near) ? '관리비' : '관리단';
  const kind = /유치권|가압류|배당요구|체납|미납|연체/.exec(near)?.[0] ?? '';
  const won = /(\d{1,3}(?:,\d{3})+|\d{5,})\s*원/.exec(text.slice(at, at + 120));
  const amount = won ? Math.round(Number(won[1].replace(/,/g, '')) / 10000) : 0;
  return {
    label: [what, kind, amount > 0 ? manwon(amount) : ''].filter(Boolean).join(' '),
    text: text.length > 400 ? `${text.slice(0, 400)}…` : text,
  };
}

/**
 * 법원경매 원본(물건 묶음이면 목록 행 배열, 첫 행 기준)에서 법원, 사건번호, 물건번호, 감정가, 유찰 횟수, 목록 수, 비고의 관리단 이야기, 소재지 구와 법정동을 읽는다.
 * claims는 저장된 배당 순위 확인(key: 법원 코드-사건 번호-물건번호).
 */
function auctionRef(raw: unknown, claims: Map<string, CourtClaims>): ListingView['auction'] {
  const rows = (Array.isArray(raw) ? raw : [raw]) as CourtRow[];
  const row = rows[0];
  if (!row || typeof row.jiwonNm !== 'string' || typeof row.srnSaNo !== 'string') return null;
  const appraisal = toNumber(row.gamevalAmt);
  return {
    court: row.jiwonNm.trim(),
    caseNo: row.srnSaNo.trim(),
    itemNo: String(row.maemulSer ?? '1'),
    appraisal: appraisal && appraisal > 0 ? Math.round(appraisal / 10000) : null,
    failed: toNumber(row.yuchalCnt) ?? 0,
    lots: rows.length,
    mgmt: mgmtNote(row.mulBigo),
    // 지분 매각: 집합건물이 아닌 목록(토지, 건물) 글자에 지분('공유자 지분 112분의 3')이 있거나, 비고에 '지분 매각'이나
    // '공유자 우선매수'(지분 경매에만 있는 권리)가 있는 것. 공유물 분할 경매처럼 전체를 파는 것은 목록에 지분이 없어 빠진다.
    share:
      rows.some((r) => {
        const text = String(r?.convAddr ?? '');
        return !text.startsWith('[집합건물') && /분의|지분/.test(text);
      }) || /지분\s*매각|공유자\s*우선\s*매수/.test(String(row.mulBigo ?? '')),
    gu: typeof row.hjguSigu === 'string' && row.hjguSigu ? row.hjguSigu : null,
    dong: typeof row.hjguDong === 'string' && row.hjguDong ? row.hjguDong : null,
    claims: withRemark(claims.get(`${row.boCd}-${row.saNo}-${row.maemulSer ?? '1'}`) ?? null, String(row.mulBigo ?? '')),
  };
}

/** 저장된 배당 순위 확인에 지금 물건 비고의 대항력 문구를 더한다(비고는 조회마다 새로 받음). */
function withRemark(claims: CourtClaims | null, remark: string): CourtClaims | null {
  if (!claims || claims.remarkSenior || !seniorInRemarks(remark)) return claims;
  return { ...claims, remarkSenior: true };
}

type OnbidRow = { scrnIndctCltrMngNo?: unknown; cltrApslEvlAvgAmt?: unknown; uscbdCnt?: unknown; onbidCltrNm?: unknown } | null | undefined;

/** 온비드 원본(검색 응답 한 건)에서 물건관리번호, 감정가, 유찰 횟수를 읽는다. court는 '온비드'. */
function onbidRef(raw: unknown): ListingView['auction'] {
  const row = raw as OnbidRow;
  if (!row || typeof row.scrnIndctCltrMngNo !== 'string') return null;
  const appraisal = toNumber(row.cltrApslEvlAvgAmt);
  return {
    court: '온비드',
    caseNo: row.scrnIndctCltrMngNo.trim(),
    itemNo: '1',
    appraisal: appraisal && appraisal > 0 ? Math.round(appraisal / 10000) : null,
    failed: toNumber(row.uscbdCnt) ?? 0,
    lots: 1,
    mgmt: null,
    // 물건명에 '지분'이 있으면 지분 매각(다른 공유자가 있음)
    share: /지분/.test(String(row.onbidCltrNm ?? '')),
    gu: null,
    dong: null,
    claims: null,
  };
}

/** 주소 글자에서 법정동 바로 뒤의 지번('316', '123-4', 산이면 '산12'). 못 찾으면 null. */
function jibunAfter(address: string, dong: string): string | null {
  const name = dong.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${name}\\s*(산\\s*)?(\\d+(?:-\\d+)?)`).exec(address);
  return m ? `${m[1] ? '산' : ''}${m[2]}` : null;
}

/** 단지 이름 자리: 주소에서 '서울특별시'를 빼고 건물 동, 층, 호 앞까지('강남구 대치동 316 은마아파트 제12동 제3층' → '강남구 대치동 316 은마아파트') */
function complexNameOf(address: string): string {
  const plain = address.replace(/^서울(특별)?시\s*/, '').replace(/\s+/g, ' ').trim();
  const cut = plain.search(/\s(제\s*)?[0-9A-Za-z가-힣]*\d+\s*동(?=[\s,]|$)|\s(제\s*)?(지하\s*)?\d+\s*층|\s(제\s*)?\d+\s*호/);
  return (cut > 0 ? plain.slice(0, cut) : plain).replace(/[,\s]+$/, '');
}

/**
 * 경매와 공매 물건의 서울 구와 지번 키('lot:강남구 대치동 316'). 구는 법원경매면 소재지 구(hjguSigu), 온비드면 시도, 시군구, 읍면동 글자,
 * 없으면 주소 글자에서 찾는다. 구를 모르면(서울 밖) gu가 null, 주소에서 법정동 뒤 지번을 못 찾으면 lot이 null.
 */
function auctionLot(source: 'courtauction' | 'onbid', l: NormalizedListing, raw: unknown): { gu: string | null; lot: string | null } {
  const address = l.address ?? '';
  let gu: string | null;
  if (source === 'courtauction') {
    const row = (Array.isArray(raw) ? raw[0] : raw) as CourtRow;
    gu = typeof row?.hjguSigu === 'string' && SEOUL_GUS.includes(row.hjguSigu) ? row.hjguSigu : seoulGuOf(address);
  } else {
    const words = String((raw as { sidoSgkEmd?: unknown } | null)?.sidoSgkEmd ?? '').split(/\s+/);
    gu = SEOUL_GUS.includes(words[1]) ? words[1] : seoulGuOf(address);
  }
  const jibun = gu && l.dong ? jibunAfter(address, l.dong) : null;
  return { gu, lot: jibun ? `lot:${gu} ${l.dong} ${jibun}` : null };
}

/**
 * 서울 아파트면 구, 단지 키와 이름, 세대수(직접 넣은 값, 없으면 건축물대장 값), 대장 조회 결과, 온비드 재산 종류(AptInfo).
 * 아파트가 아니거나 서울 구를 모르면 null.
 * 단지 키: 법원경매, 온비드는 구, 법정동, 주소의 지번('lot:강남구 대치동 316'), 네이버는 단지 번호('nv:1234'), 못 정하면 매물 하나('id:…').
 */
function aptRef(
  id: string, source: string, l: NormalizedListing, raw: unknown, households: Map<string, number>, registry: Map<string, AptRegistry>,
): AptInfo | null {
  if (!isApartmentType(l.buildingType)) return null;
  const address = l.address ?? '';
  let gu: string | null = null;
  let complexKey: string | null = null;
  let complexName = address ? complexNameOf(address) : l.title;
  let property: string | null = null;
  if (source === 'courtauction' || source === 'onbid') {
    ({ gu, lot: complexKey } = auctionLot(source, l, raw));
    const kind = source === 'onbid' ? (raw as { scrnPrptDvsnNm?: unknown } | null)?.scrnPrptDvsnNm : null;
    property = typeof kind === 'string' && kind.trim() ? kind.trim() : null;
  } else {
    gu = /서울/.test(address) ? seoulGuOf(address) : null;
    if (source === 'naver') {
      const rep = (raw as { representativeArticleInfo?: { complexNumber?: unknown; complexName?: unknown } } | null)?.representativeArticleInfo;
      if (rep?.complexNumber != null && String(rep.complexNumber)) complexKey = `nv:${rep.complexNumber}`;
      if (typeof rep?.complexName === 'string' && rep.complexName.trim()) complexName = rep.complexName.trim();
    }
  }
  if (!gu) return null;
  complexKey ??= `id:${id}`;
  const manual = households.get(complexKey) ?? null;
  const reg = registry.get(complexKey) ?? null;
  const fromRegistry = reg?.status === 'ok' ? reg.households : null;
  return {
    gu,
    complexKey,
    complexName: complexName.slice(0, 80),
    households: manual ?? fromRegistry,
    householdsFrom: manual != null ? 'manual' : fromRegistry != null ? 'registry' : null,
    registry: reg,
    property,
  };
}

/** 다세대, 연립 같은 빌라(아파트, 오피스텔, 단독주택 갈래는 뺀다) */
const isVillaType = (t: string | null | undefined) => /다세대|연립|빌라|도시형생활주택/.test(t ?? '') && !isApartmentType(t) && !isDetachedHouseType(t) && !/오피스텔/.test(t ?? '');

/**
 * 재개발 구역 정보(PlotZone). 경매와 공매는 단독주택 갈래 주거, 땅만 파는 토지, 아파트, 빌라를 주소의 지번으로 보고,
 * 네이버 서울 아파트 매매는 단지 키('nv:1234')로 묶어 단지 좌표로 찾은 필지(points)로 본다. 다른 물건은 null.
 * 지번 키와 필지 번호를 못 정하면 why에 까닭(서울 밖, 지번 없음, 법정동 코드 모름, 좌표에 필지 없음)을 둔다.
 */
function zoneRef(
  source: string, l: NormalizedListing, raw: unknown, zones: Map<string, LandZoneCheck>, points: Map<string, store.PointParcel>,
): PlotZone | null {
  if (source === 'naver') return naverZoneRef(l, raw, zones, points);
  if (source !== 'courtauction' && source !== 'onbid') return null;
  const section = listingSection({ source: source as SourceId, buildingType: l.buildingType });
  const t = l.buildingType;
  const form = section === 'land' ? 'land' : section !== 'auction' ? null : isDetachedHouseType(t) ? 'house' : isApartmentType(t) ? 'apt' : isVillaType(t) ? 'villa' : null;
  if (!form) return null;
  const base = { form, basis: 'lot', parcel: null, point: null } as const;
  const { gu, lot } = auctionLot(source, l, raw);
  const parsed = lot ? parseLot(lot) : null;
  const pnu = parsed ? pnuOf(parsed) : null;
  if (!lot || !pnu) {
    const why = !gu ? '서울 주소가 아니라 확인하지 않음' : !lot || !parsed ? '주소에서 지번을 못 찾음' : `법정동 코드를 모름(${parsed.gu} ${parsed.dong})`;
    return { ...base, lot: null, pnu: null, why, check: null };
  }
  return { ...base, lot, pnu, why: null, check: zones.get(lot) ?? null };
}

/** 경매와 공매 주소의 단지 이름(지번 뒤 글자, '노원구 상계동 1234, 상계주공아파트 제601동' → '상계주공아파트'). 지번 뒤에 이름이 없으면 null. */
function auctionComplexName(address: string): string | null {
  const m = /^.*?\d+(?:-\d+)?[,\s]+(.+)$/.exec(complexNameOf(address));
  return m && /[가-힣A-Za-z]/.test(m[1]) ? m[1] : null;
}

/** 필지 주소('서울특별시 노원구 상계동 700')가 그 구, 법정동이면 번지('700'), 아니면 null. */
function parcelJibun(addr: string | null, gu: string, dong: string): string | null {
  const m = /\s(\S+)\s(\S+)\s(산?\d+(?:-\d+)?)$/.exec(addr ?? '');
  return m && m[1] === gu && m[2] === dong ? m[3] : null;
}

/**
 * 서울 아파트 매물 값을 같은 단지, 같은 전용면적의 국토부 실거래와 비교한다(trade-compare).
 * 경매와 공매 최저가는 주소 지번('lot:노원구 상계동 1234')이 같은 실거래, 없으면 주소의 단지 이름으로,
 * 네이버 매매가는 단지 이름으로, 없으면 단지 좌표로 찾은 필지(points)의 번지로 단지를 맞춘다. compareTrades는 목록을 만들 때 한 번 정한 비교 함수(tradeComparer).
 */
function tradeRef(
  source: string, l: NormalizedListing, raw: unknown, points: Map<string, store.PointParcel>, compareTrades: ReturnType<typeof tradeComparer>,
): TradeRef | null {
  if (!isApartmentType(l.buildingType)) return null;
  if (source === 'courtauction' || source === 'onbid') {
    const price = l.prices.find((p) => p.deal === 'auction')?.price ?? null;
    const lot = parseLot(auctionLot(source, l, raw).lot ?? '');
    if (!price || !lot) return null;
    const ways: TradeMatch[] = [{ basis: 'jibun', gu: lot.gu, dong: lot.dong, value: `${lot.san ? '산' : ''}${lot.bun}${lot.ji !== '0' ? `-${lot.ji}` : ''}` }];
    const name = l.address ? auctionComplexName(l.address) : null;
    if (name) ways.push({ basis: 'name', gu: lot.gu, dong: lot.dong, value: name });
    return compareTrades(ways, l.areaM2, price);
  }
  if (source !== 'naver') return null;
  const sale = l.prices.find((p) => p.deal === 'sale')?.price ?? null;
  const gu = seoulGuOf(l.address ?? '');
  if (!sale || !gu || !l.dong) return null;
  const rep = (raw as { representativeArticleInfo?: { complexNumber?: unknown; complexName?: unknown } } | null)?.representativeArticleInfo;
  const ways: TradeMatch[] = [];
  if (typeof rep?.complexName === 'string' && rep.complexName.trim()) ways.push({ basis: 'name', gu, dong: l.dong, value: rep.complexName.trim() });
  const parcel = rep?.complexNumber != null && String(rep.complexNumber) ? points.get(`nv:${rep.complexNumber}`) : undefined;
  const jibun = parcel?.status === 'ok' && parcel.lat === l.lat && parcel.lng === l.lng ? parcelJibun(parcel.addr, gu, l.dong) : null;
  if (jibun) ways.push({ basis: 'parcel', gu, dong: l.dong, value: jibun });
  return compareTrades(ways, l.areaM2, sale);
}

/** 네이버 서울 아파트 매매의 구역 정보: 단지 번호와 좌표가 있어야 본다(매물 주소에는 지번이 없다). */
function naverZoneRef(l: NormalizedListing, raw: unknown, zones: Map<string, LandZoneCheck>, points: Map<string, store.PointParcel>): PlotZone | null {
  if (!isApartmentType(l.buildingType) || !l.prices.some((p) => p.deal === 'sale') || !seoulGuOf(l.address ?? '')) return null;
  const complex = (raw as { representativeArticleInfo?: { complexNumber?: unknown } } | null)?.representativeArticleInfo?.complexNumber;
  const point = l.lat != null && l.lng != null ? { lat: l.lat, lng: l.lng } : null;
  const base = { form: 'apt', basis: 'point', parcel: null, point } as const;
  if (complex == null || !String(complex) || !point) return { ...base, lot: null, pnu: null, why: '단지 번호나 좌표가 없어 확인하지 않음', check: null };
  const lot = `nv:${complex}`;
  const p = points.get(lot);
  if (p && (p.lat !== point.lat || p.lng !== point.lng)) return { ...base, lot, pnu: null, why: null, check: null };
  if (!p || p.status === 'error') return { ...base, lot, pnu: null, why: p?.error ? `단지 좌표로 필지를 못 찾음(${p.error})` : null, check: null };
  if (p.status === 'none' || !p.pnu) return { ...base, lot, pnu: null, why: '단지 좌표에 필지가 없음', check: null };
  return { ...base, lot, pnu: p.pnu, parcel: p.addr, why: null, check: zones.get(lot) ?? null };
}

const FULL_OPTION = /풀\s*옵션|풀옵/;
const NO_OPTION = /무\s*옵션|노\s*옵션|옵션\s*없음/;

/**
 * 옵션(가전, 가구) 정보. 모르면 null.
 * 집토스는 옵션 목록(options, 비었으면 옵션 없음)과 가격의 isFullOption, 피터팬은 풀옵션 표시(additional_options.is_full_option),
 * 그 밖에는 제목이나 네이버 소개 글(articleFeatureDescription)의 '풀옵션', '무옵션' 글자로 정한다.
 */
export function optionsRef(source: string, raw: unknown, title: string): ListingView['options'] {
  const r = (raw ?? {}) as {
    options?: unknown;
    prices?: { isFullOption?: unknown }[];
    additional_options?: { is_full_option?: unknown };
    representativeArticleInfo?: { articleDetail?: { articleFeatureDescription?: unknown } };
  };
  const intro = r.representativeArticleInfo?.articleDetail?.articleFeatureDescription;
  const text = [title, typeof intro === 'string' ? intro : ''].join(' ');
  const saysFull = FULL_OPTION.test(text);
  const saysNone = NO_OPTION.test(text) && !saysFull;
  if (source === 'ziptoss' && Array.isArray(r.options)) {
    const list = r.options.filter((x): x is string => typeof x === 'string');
    return { list, full: saysFull || (Array.isArray(r.prices) && r.prices.some((p) => p?.isFullOption === true)) };
  }
  if (source === 'peterpanz' && r.additional_options) {
    return { list: saysNone ? [] : null, full: saysFull || Number(r.additional_options.is_full_option) === 1 };
  }
  return saysFull || saysNone ? { list: saysNone ? [] : null, full: saysFull } : null;
}

/** 근린생활시설 글자. 근린공원, 최근생, 인근생활, 부근생, 접근생 같은 낱말은 걸리지 않는다. */
const NEIGH_WORD = /근린\s*생활\s*시설|(?<![최부인접측직])근생(?!활)/g;
/** 위반건축물이나 허가 없이 고친 건축 글자 */
const VIOLATION_WORD = /위반\s*건축물|위법\s*건축물|불법\s*(?:건축물|건물|증축|개축|개조|용도\s*변경)|무단\s*(?:증축|용도\s*변경)/g;
/** 주택 용도 글자(근린생활시설과 함께 있으면 섞인 건물로 본다) */
const HOME_USE = /주택|다가구|다세대|다중|연립|아파트|기숙사|오피스텔/;
/** 찾은 낱말 바로 뒤에 오면 아니라는 뜻('근생 아님', '위반건축물 없음', '근생X') */
const NOT_AFTER = /^\s*(?:건물\s*|표시\s*)?(?:아님|아닌|아니|없음|없는|없고|해당\s*없|해제|[xX×](?![a-zA-Z]))/;
/** 찾은 낱말 앞뒤 15자 안에 있으면 지금 용도가 아니라 바꾸거나 쓸 수 있다는 권유로 본다('용도변경 후 근린생활시설로 사용 추천', '근생 주택 사옥 등 다목적 활용') */
const SUGGEST = /용도\s*변경|전환|추천|활용/;
const LEVEL_RANK: Record<LedgerHit['level'], number> = { sure: 3, mixed: 2, said: 1 };
const stronger = (a: LedgerHit | null, b: LedgerHit | null) => (!a ? b : !b ? a : LEVEL_RANK[b.level] > LEVEL_RANK[a.level] ? b : a);

/**
 * text에서 re(전역 정규식)에 걸린 곳 중 아니라는 뜻이 아닌 첫 곳(suggest면 권유도 뺌). 없으면 null.
 * near: 그 근처 글자(앞 30자, 뒤 50자, 잘랐으면 '…'), before와 after: 바로 앞 20자와 뒤 15자.
 */
function findWord(text: string, re: RegExp, suggest = false): { near: string; before: string; after: string } | null {
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    const end = at + m[0].length;
    const after = text.slice(end, end + 15);
    if (NOT_AFTER.test(after)) continue;
    if (suggest && SUGGEST.test(text.slice(Math.max(0, at - 15), end + 15))) continue;
    const from = Math.max(0, at - 30);
    const to = Math.min(text.length, end + 50);
    const near = `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`;
    return { near, before: text.slice(Math.max(0, at - 20), at), after };
  }
  return null;
}

type NaverDetail = { articleDetail?: { articleFeatureDescription?: unknown } } | null | undefined;

/**
 * 건축물대장에 걸리는 표시(근린생활시설 용도, 위반건축물). 둘 다 못 찾았으면 null.
 * 집토스: 건물 정보의 주용도와 기타용도(건축물대장 값). 근린생활시설만 있으면 sure, 주택 용도도 있으면 mixed.
 * 주용도가 근린생활시설이 아니고 오피스텔이나 아파트 건물(건물 종류나 매물 유형)이면 상가 층이 딸린 건물이라 보지 않는다.
 * 법원경매: 물건 비고(공부상 근린생활시설이면 sure, 주택과 같이 적혔으면 mixed, 위반건축물은 '여부'나 '유무'가 아니면 sure)와
 * 목록 글자(건물 용도, 주택과 섞이면 mixed). 그 밖: 제목과 네이버 소개 글에 적혔으면 said.
 * 근생은 상가와 토지(경매 상가 칸, 땅만 파는 물건)에는 붙이지 않는다.
 */
export function ledgerRef(source: string, l: NormalizedListing, raw: unknown): ListingView['ledger'] {
  let neigh: LedgerHit | null = null;
  let violation: LedgerHit | null = null;
  const kind = kindOf(l);
  if (source === 'ziptoss') {
    const b = (raw as { building?: { mainPurpose?: unknown; subPurpose?: unknown; type?: unknown } } | null)?.building;
    const main = typeof b?.mainPurpose === 'string' ? b.mainPurpose.trim() : '';
    const sub = typeof b?.subPurpose === 'string' ? b.subPurpose.trim() : '';
    const uses = `${main} ${sub}`;
    // 주용도가 오피스텔이나 아파트이고 근린생활시설은 딸린 용도이면 그 집은 오피스텔이나 아파트 호실이라 보지 않는다.
    const mainNeigh = /^\s*(?:제\s*\d\s*종\s*)?근린\s*생활\s*시설/.test(main);
    const flat = !mainNeigh && (/오피스텔|아파트/.test(String(b?.type ?? '')) || kind === 'officetel' || kind === 'apt') && /오피스텔|아파트/.test(uses);
    if (!flat && findWord(uses, NEIGH_WORD)) {
      neigh = {
        level: HOME_USE.test(uses) ? 'mixed' : 'sure',
        from: '집토스 건물 정보(건축물대장 용도)',
        text: `주용도 ${main || '모름'}${sub ? `, 기타용도 ${sub}` : ''}`,
      };
    }
  } else if (source === 'courtauction') {
    const rows = (Array.isArray(raw) ? raw : [raw]) as CourtRow[];
    const joined = (pick: (r: NonNullable<CourtRow>) => unknown) => [...new Set(rows.map((r) => (r ? String(pick(r) ?? '') : '')).filter(Boolean))].join(' ');
    const remark = joined((r) => r.mulBigo);
    const lots = joined((r) => r.pjbBuldList ?? r.convAddr);
    const inRemark = findWord(remark, NEIGH_WORD);
    if (inRemark) {
      const level = HOME_USE.test(inRemark.near) ? 'mixed' : /공부상/.test(inRemark.before) ? 'sure' : 'said';
      neigh = { level, from: '법원 물건 비고', text: inRemark.near };
    }
    const inLots = findWord(lots, NEIGH_WORD);
    if (inLots) neigh = stronger(neigh, { level: HOME_USE.test(lots) ? 'mixed' : 'sure', from: '법원 목록(건물 용도)', text: inLots.near });
    const bad = findWord(remark, VIOLATION_WORD);
    if (bad) violation = { level: /^\s*(?:여부|유무)/.test(bad.after) ? 'said' : 'sure', from: '법원 물건 비고', text: bad.near };
  } else {
    const texts = [{ from: '제목', text: l.title ?? '' }];
    if (source === 'naver') {
      const r = raw as { representativeArticleInfo?: NaverDetail; duplicatedArticleInfo?: { articleInfoList?: NaverDetail[] } } | null;
      for (const x of [r?.representativeArticleInfo, ...(r?.duplicatedArticleInfo?.articleInfoList ?? [])]) {
        const intro = x?.articleDetail?.articleFeatureDescription;
        if (typeof intro === 'string' && intro.trim()) texts.push({ from: '네이버 소개 글', text: intro });
      }
    }
    for (const t of texts) {
      const n = findWord(t.text, NEIGH_WORD, true);
      if (n && !neigh) neigh = { level: 'said', from: t.from, text: n.near };
      const v = findWord(t.text, VIOLATION_WORD);
      if (v && !violation) violation = { level: 'said', from: t.from, text: v.near };
    }
  }
  if (kind === 'shop' || kind === 'land') neigh = null;
  return neigh || violation ? { neigh, violation } : null;
}

/**
 * 사는 매물(매매, 경매, 공매)이면 좌표가 든 정비사업 구역. 구역 밖이거나 좌표가 없거나 전월세만 있는 매물이면 null.
 * zonesAt은 목록을 만들 때 한 번 정한 구역 찾기 함수(zonesLookup).
 */
function redevRef(source: string, l: NormalizedListing, zonesAt: ReturnType<typeof zonesLookup>): ListingView['redev'] {
  if (l.lat == null || l.lng == null) return null;
  if (source !== 'courtauction' && source !== 'onbid' && !l.prices.some((p) => p.deal === 'sale' || p.deal === 'auction')) return null;
  const at = zonesAt(l.lat, l.lng);
  return at?.hits.length ? at : null;
}

/** 같은 자리 예전 매물(sameSpotSince)을 찾아 붙이는 기간: 처음 본 지 이만큼 안 된 매물 */
const SAME_SPOT_DAYS = 2;

/**
 * 매물 + 판정 + 확인하지 않은 변화를 화면용으로 합친다. range를 주면 그 행 번호 구간의 매물만 만든다(워커 여럿이 나눠 만들 때).
 * 구간마다 만든 것을 구간 순서대로 이으면 통째로 만든 것과 같다.
 */
export function buildListingViews(range: store.RowRange = store.ALL_ROWS): ListingView[] {
  const rows = store.listingViewRows(range);
  const courtRaw = store.rawBySource('courtauction');
  const onbidRaw = store.rawBySource('onbid');
  const courtClaims = store.courtClaimsAll();
  /** 옵션을 읽는 원본(집토스 옵션 목록, 피터팬 풀옵션 표시, 네이버 소개 글과 단지 번호). 큰 네이버와 피터팬 원본은 쓰는 칸만 읽는다. */
  const optionRaw = new Map([...store.rawBySource('ziptoss'), ...store.peterpanzViewRaw(range), ...store.naverViewRaw(range)]);
  const redevAt = zonesLookup();
  const compareTrades = tradeComparer();
  const households = store.complexHouseholds();
  const registry = store.registryRows();
  const zones = store.zoneChecks();
  const points = store.pointParcels();
  const verdicts = new Map(store.allVerdicts().map((v) => [v.listing_id, v]));
  const seen = store.seenTimes();
  const contacted = store.contactedTimes();
  const notes = store.notesMap();
  const events = store.unackedEvents();
  const newIds = new Set(events.filter((e) => e.type === 'new').map((e) => e.listing_id));
  // 화면은 처음 본 지 하루가 안 된 매물에만 쓰므로, 이틀 안에 처음 본 매물만 찾아 붙인다(받는 양을 줄이려고).
  const sameSpot = store.sameSpotSince(new Date(Date.now() - SAME_SPOT_DAYS * 86_400_000).toISOString());
  const unreadPriceIds = new Set(events.filter(e => e.type.startsWith('price_')).map(e => e.id));
  const changes = new Map(store.latestPriceEvents().map(e => {
    const { before, after } = JSON.parse(e.detail!) as { before: PriceOption[]; after: PriceOption[] };
    const change = { type: e.type as PriceChangeType, before, after, at: e.created_at };
    return [e.listing_id, { change, unread: unreadPriceIds.has(e.id) }];
  }));

  const dabangAddresses = store.dabangAddressMap();
  // 30일 지나 폴더를 지운 조회의 스크린샷은 '출처 보기'를 숨긴다.
  const purgedThrough = Number(store.getSetting(RUN_FILES_PURGED_KEY) ?? 0) || 0;
  // 다방은 목록에 주소가 없어 '주소 보기'로 받아 둔 지번 주소를 채운다(사이트가 준 주소가 있으면 그것을 쓴다).
  // 직방은 예전에 목록을 받은 화면 주소를 원본 주소로 저장했다. 다시 받지 않은 매물도 그 방 화면이 열리게 번호로 만든다.
  // 직방 사진도 예전에는 크기 조건 없는 주소(400 오류)로 저장했다. 다시 받지 않은 매물도 사진이 보이게 조건을 붙인다(zigbangThumb).
  const parse = (r: store.ListingViewRow) => {
    const data = JSON.parse(r.data) as NormalizedListing;
    const address = !data.address && r.source === 'dabang' ? dabangAddresses.get(r.id) : undefined;
    const zig = r.source === 'zigbang';
    const url = zig ? zigbangItemPage(r.source_id) : undefined;
    const thumbnail = zig && data.thumbnail ? zigbangThumb(data.thumbnail) : undefined;
    return {
      row: r,
      data: address || url ? { ...data, ...(address ? { address } : {}), ...(url ? { url } : {}), ...(thumbnail ? { thumbnail } : {}) } : data,
    };
  };
  const parsed = rows.map(parse);
  // 버린 매물과 비슷한지는 구간을 나눠 만들 때도 구간 밖까지 모든 버린 매물과 견준다.
  const whole = range.from == null && range.to == null;
  const discarded = (whole ? parsed : store.discardedViewRows().map(parse)).filter(({ row }) => verdicts.get(row.id)?.verdict === 'discard');

  return parsed.map(({ row, data }) => {
    const verdict = verdicts.get(row.id);
    const raw = row.source === 'courtauction' ? courtRaw.get(row.id) : row.source === 'onbid' ? onbidRaw.get(row.id) : optionRaw.get(row.id);
    const reason = verdict?.reason ?? null;
    const price = changes.get(row.id);
    // 원본 데이터 설명표(explain)는 '원본 데이터' 버튼을 누를 때 따로 불러온다(listingViewRows가 이미 뺐다). 건물 구분 값은 화면이 쓰지 않는다.
    const { buildingKey: _buildingKey, ...rest } = data;
    return {
      ...rest,
      id: row.id,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      status: row.status,
      verdict: verdict?.verdict ?? null,
      verdictReason: reason,
      isNew: newIds.has(row.id),
      ...(sameSpot.has(row.id) ? { sameSpotSince: sameSpot.get(row.id) } : {}),
      priceChange: price?.unread ? price.change : null,
      ...(price && !price.unread ? { latestPriceChange: price.change } : {}),
      seenAt: seen.get(row.id) ?? null,
      contactedAt: contacted.get(row.id) ?? null,
      note: notes.get(row.id)?.note ?? null,
      noteAt: notes.get(row.id)?.updatedAt ?? null,
      relistedOf: reason?.startsWith('relisted:') ? reason.slice('relisted:'.length) : null,
      similarToDiscarded: !verdict && discarded.some((d) => d.row.id !== row.id && looksSimilar(data, d.data)),
      // 조회 번호, 그때 연 페이지 주소, 스크린샷은 '출처 보기'를 열 때 listingSource로 받는다(페이지 주소만 목록의 3분의 1쯤 됐다).
      sourceShot: !!row.shot && !screenshotPurged({ runId: row.shot_run }, purgedThrough),
      auction: row.source === 'courtauction' ? auctionRef(courtRaw.get(row.id), courtClaims) : row.source === 'onbid' ? onbidRef(onbidRaw.get(row.id)) : null,
      options: optionsRef(row.source, optionRaw.get(row.id), data.title ?? ''),
      apt: aptRef(row.id, row.source, data, raw, households, registry),
      zone: zoneRef(row.source, data, raw, zones, points),
      trade: tradeRef(row.source, data, raw, points, compareTrades),
      redev: redevRef(row.source, data, redevAt),
      ledger: ledgerRef(row.source, data, raw),
    };
  });
}

/**
 * 매물 하나를 모은 조회 화면('출처 보기'): 조회 번호, 그때 연 페이지, 스크린샷. 30일 지나 폴더를 지운 조회면 스크린샷은 null.
 * 매물이 없으면 undefined, 기록이 없으면 null.
 */
export function listingSource(id: string): SeenRef | null | undefined {
  const ref = store.listingSeenRef(id);
  if (!ref) return ref;
  const purgedThrough = Number(store.getSetting(RUN_FILES_PURGED_KEY) ?? 0) || 0;
  return screenshotPurged(ref, purgedThrough) ? { ...ref, screenshot: null } : ref;
}

/** 법원 물건 상태 코드의 이름. moved, unsold는 경매사건검색으로 본 그 날 결과가 없는 경우. */
const COURT_STATUS: Record<string, string> = {
  '02': '매각',
  '03': '유찰',
  '04': '매각허가결정',
  '05': '매각불허가결정',
  '06': '대금납부',
  '07': '대금미납',
  '08': '매각허가취소결정',
  moved: '기일 넘어감',
  unsold: '매각 안 됨',
};
/** 낙찰가가 있는 상태(매각, 매각허가결정, 대금납부, 대금미납, 매각허가취소결정) */
const SOLD_STATUS = new Set(['02', '04', '06', '07', '08']);
const toManwon = (won: number | null) => (won == null ? null : Math.round(won / 10000));

/** 저장된 법원경매 매각 결과 중 gus(구 이름)에 있는 것을 화면용으로(매각기일 최근 순). 대시보드가 모은 물건이면 그 매물 id를 붙인다. */
export function buildAuctionResultViews(gus: string[]): AuctionResultView[] {
  // 법원경매 매물의 건물 구분 값만 읽는다. 예전에는 매물 전체를 data째 읽어 요청마다 서버가 0.7초쯤 멈췄다.
  const byBuilding = new Map<string, string>();
  for (const { id, key } of store.buildingKeysOf('courtauction')) {
    if (key) byBuilding.set(key as string, id);
  }
  return store.auctionResultRows(gus).map((r) => ({
    key: r.key,
    saleDate: r.sale_date,
    court: r.court,
    caseNo: r.case_no,
    itemNo: r.item_no,
    gu: r.gu,
    dong: r.dong,
    address: r.address,
    usage: r.usage,
    kind: r.kind,
    areaM2: r.area_m2,
    lots: r.lots,
    failed: r.failed,
    appraisal: toManwon(r.appraisal),
    minPrice: toManwon(r.min_price),
    amount: toManwon(r.amount),
    status: COURT_STATUS[r.status] ?? r.status,
    sold: SOLD_STATUS.has(r.status) && (r.amount ?? 0) > 0,
    lat: r.lat,
    lng: r.lng,
    via: r.via,
    listingId: byBuilding.get(`ca-${r.key}`) ?? null,
  }));
}

/** 비율(%) 여러 개를 요약한다. 없으면 null. */
function ratioStats(values: number[]): RatioStats | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  return {
    count: sorted.length,
    median: sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2,
    mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

/** 유찰 횟수 묶음('0', '1', '2', '3+'). 모르면 null. */
const failedBucket = (failed: number | null) => (failed == null ? null : failed >= 3 ? '3+' : String(failed));

/**
 * 최근 1년(이 컴퓨터 날짜 기준) 매각 결과를 종류별로, gus의 구마다 그리고 서울 전체(SEOUL)로 요약한다.
 * 주거 중 단독주택 갈래(isDetachedHouseType)는 house로도 한 번 더 센다.
 * 낙찰, 유찰, 불허가만 센다(기일이 넘어간 것은 유찰인지 변경인지 몰라 뺀다).
 */
export function buildAuctionResultSummary(gus: string[]): AuctionResultSummary[] {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 1);
  const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  interface Group {
    area: string;
    kind: AuctionSummaryKind;
    held: number;
    sold: number;
    dates: string[];
    overAppraisal: number[];
    overMin: number[];
    overMinByFailed: Map<string, number[]>;
    amount: number;
    appraisal: number;
  }
  const groups = new Map<string, Group>();
  for (const r of store.auctionResultRatioRows(from)) {
    const sold = SOLD_STATUS.has(r.status) && (r.amount ?? 0) > 0;
    if (!sold && r.status !== '03' && r.status !== '05') continue;
    const kinds: AuctionSummaryKind[] = r.kind === 'home' && isDetachedHouseType(r.usage) ? ['home', 'house'] : [r.kind];
    for (const [kind, area] of kinds.flatMap((k) => (r.gu && gus.includes(r.gu) ? [r.gu, SEOUL] : [SEOUL]).map((a) => [k, a] as const))) {
      const key = `${area}|${kind}`;
      const g: Group = groups.get(key) ?? { area, kind, held: 0, sold: 0, dates: [], overAppraisal: [], overMin: [], overMinByFailed: new Map(), amount: 0, appraisal: 0 };
      groups.set(key, g);
      g.held++;
      g.dates.push(r.sale_date);
      if (!sold) continue;
      g.sold++;
      const amount = r.amount!;
      if (r.appraisal) {
        g.overAppraisal.push((amount / r.appraisal) * 100);
        g.amount += amount;
        g.appraisal += r.appraisal;
      }
      if (r.min_price) {
        const x = (amount / r.min_price) * 100;
        g.overMin.push(x);
        const bucket = failedBucket(r.failed);
        if (bucket) g.overMinByFailed.set(bucket, [...(g.overMinByFailed.get(bucket) ?? []), x]);
      }
    }
  }
  return [...groups.values()].map((g) => {
    const dates = g.dates.sort();
    return {
      area: g.area,
      kind: g.kind,
      held: g.held,
      sold: g.sold,
      from: dates[0] ?? null,
      to: dates[dates.length - 1] ?? null,
      appraisal: ratioStats(g.overAppraisal),
      weighted: g.appraisal ? (g.amount / g.appraisal) * 100 : null,
      minPrice: ratioStats(g.overMin),
      minPriceByFailed: ['0', '1', '2', '3+'].flatMap((failed) => {
        const stats = ratioStats(g.overMinByFailed.get(failed) ?? []);
        return stats ? [{ failed, stats }] : [];
      }),
    };
  });
}

/** 주소 글자에서 처음 나오는 법정동과 지번('역삼동 123-45', '을지로3가 12-3'). 못 찾으면 null. */
function lotOf(text: string): string | null {
  const m = /([가-힣]+(?:동|\d+가))\s*(?:산\s*)?(\d+(?:-\d+)?)/.exec(text);
  return m ? `${m[1]} ${m[2]}` : null;
}

/** 온비드 등록 기관 이름에서 회사 표시를 뺀다('주식회사 무궁화신탁' → '무궁화신탁', '케이비부동산신탁주식회사' → 'KB부동산신탁'). 공고 곳의 짧은 이름(NOTICE_SHORT)과 같아진다. */
const orgName = (s: string) => s.replace(/주식회사|\(주\)|\s/g, '').replace(/^케이비/, 'KB');

/** 'YYYY-MM-DD HH:MM' 두 개 → '03.12' 또는 '03.10~03.12'. 날짜가 없으면 null. */
function bidDays(begin: string, end: string): string | null {
  const day = (t: string) => (/^\d{4}-(\d{2})-(\d{2})/.exec(t) ?? []).slice(1).join('.');
  const a = day(begin);
  const b = day(end);
  return a ? (b && b !== a ? `${a}~${b}` : a) : null;
}

type TrustItem = { org: string; lot: string | null; pbanc: string; price: number | null; area: number | null; begin: string; end: string; failed: number };

/** 모은 온비드 물건 중 신탁사가 등록한 것(등록 기관 이름에 '신탁'). */
function onbidTrustItems(): TrustItem[] {
  const items: TrustItem[] = [];
  for (const raw of store.rawBySource('onbid').values()) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const org = orgName(String(r.regOrgNm ?? ''));
    if (!org.includes('신탁')) continue;
    const price = r.lowstBidPrcHideDivCd === '0001' ? toNumber(r.lowstBidPrc) : null;
    const bld = toNumber(r.bldSqms);
    const land = toNumber(r.landSqms);
    items.push({
      org,
      lot: lotOf(String(r.onbidCltrNm ?? '')),
      pbanc: String(r.onbidPbancNo ?? ''),
      price: price && price > 0 ? Math.round(price / 10000) : null,
      area: bld && bld > 0 ? bld : land && land > 0 ? land : null,
      begin: String(r.pbctBegnDtm ?? ''),
      end: String(r.pbctDdlnDt ?? ''),
      failed: toNumber(r.uscbdCnt) ?? 0,
    });
  }
  return items;
}

const sqm = (m2: number) => (Math.round(m2 * 10) / 10).toLocaleString('ko-KR');
const monthDay = (iso: string) => `${iso.slice(5, 7)}.${iso.slice(8, 10)}`;

/**
 * 같은 신탁사가 온비드에 올린 같은 지번 물건의 숫자. 지번이 맞는 물건이 든 온비드 공고 중 입찰 시작이 가장 늦은 것 하나의 물건 전부를 센다(제목의 '외 N호'도 들어옴).
 * amount는 그 물건들의 최저입찰가 중 가장 낮은 값(만원), areaM2는 물건이 하나일 때 면적, note는 입찰 날짜(끝났으면 '끝'), 유찰 횟수, 여럿이면 면적 범위. 없으면 null.
 * now는 'YYYY-MM-DD HH:MM'.
 */
function onbidFacts(n: NoticeView, items: TrustItem[], now: string): NoticeFacts | null {
  const lot = lotOf(n.title) ?? (n.place ? lotOf(n.place) : null);
  const org = NOTICE_SHORT[n.source];
  const hits = lot ? items.filter((i) => i.org === org && i.lot === lot) : [];
  if (!hits.length) return null;
  const pbanc = hits.reduce((a, b) => (b.begin > a.begin ? b : a)).pbanc;
  const group = pbanc ? items.filter((i) => i.org === org && i.pbanc === pbanc) : hits;
  const prices = group.map((i) => i.price).filter((v): v is number => v != null);
  const areas = group.map((i) => i.area).filter((v): v is number => v != null);
  const days = bidDays(group[0].begin, group[0].end);
  const ended = group.every((i) => i.end && i.end < now);
  const note = [
    `온비드${days ? ` ${days} 입찰${ended ? ' 끝' : ''}` : ''}`,
    `유찰 ${Math.max(...group.map((i) => i.failed))}회`,
    group.length > 1 && areas.length ? `${sqm(Math.min(...areas))}~${sqm(Math.max(...areas))}㎡` : null,
  ].filter(Boolean).join(', ');
  return {
    amount: prices.length ? { label: group.length > 1 ? `${group.length}건 중 최저` : '최저가', value: Math.min(...prices) } : null,
    areaM2: group.length === 1 ? (areas[0] ?? null) : null,
    note,
  };
}

/**
 * 공고문 차수 표의 숫자: 오늘이나 그 뒤 첫 입찰 차수(다 지났으면 마지막 차수)의 최저가와 날짜. 가격을 아는 차수가 없으면 null.
 * 호실이 여럿이면 그 차수에서 가장 낮은 값. 글자 인식으로 읽은 공고문이면 note에 '(글자 인식)'. today는 'YYYY-MM-DD'.
 */
function docFacts(doc: TrustDocView, today: string): NoticeFacts | null {
  const priced = doc.rounds.filter((r) => r.price != null);
  if (!priced.length) return null;
  const next = priced.find((r) => r.bid != null && r.bid >= today);
  const r = next ?? priced[priced.length - 1];
  const last = doc.rounds[doc.rounds.length - 1].no;
  const day = r.bid ? monthDay(r.bid) : null;
  return {
    amount: { label: r.count > 1 ? `${r.no}차 ${r.count}건 중 최저` : `${r.no}차 최저가`, value: r.price! },
    areaM2: null,
    note: `공고문${doc.ocr ? '(글자 인식)' : ''} ${next ? `${day} 입찰, ${last}차까지` : `${last}차 입찰 끝${day ? `(${day})` : ''}`}`,
  };
}

/**
 * 신탁사 공매 공고에 첨부 공고문을 읽은 결과(doc)와 줄에 보일 숫자(facts)를 붙인다.
 * facts는 이미 있으면 그대로, 없으면 같은 신탁사가 온비드에 올린 같은 지번 물건의 숫자(onbidFacts), 그것도 없으면 공고문 차수 표의 숫자(docFacts).
 */
export function withTrustFacts(notices: NoticeView[]): NoticeView[] {
  const trust = new Set(noticeSourcesOf('trust'));
  if (!notices.some((n) => trust.has(n.source))) return notices;
  const docs = store.trustDocsByNotice();
  const items = onbidTrustItems();
  const d = new Date();
  const p2 = (v: number) => String(v).padStart(2, '0');
  const today = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const now = `${today} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  return notices.map((n) => {
    if (!trust.has(n.source)) return n;
    const row = docs.get(n.id);
    const doc: TrustDocView | null = row
      ? {
        name: row.name, url: row.url, readAt: row.read_at, rounds: row.rounds ? (JSON.parse(row.rounds) as TrustDocRound[]) : [],
        lines: row.line_count, ocr: row.ocr === 1, error: row.error,
      }
      : null;
    const facts = n.facts ?? onbidFacts(n, items, now) ?? (doc ? docFacts(doc, today) : null);
    return { ...n, doc, facts };
  });
}
