const { test } = require('node:test');
const assert = require('node:assert');

const {
  parseBulletin,
  buildPayload,
  buildPriceRows,
} = require('../services/officialSources.service');

// Excerpt of the real bulletin (Wizara ya Kilimo, 30 Novemba – 04 Desemba 2026)
// keeping the table layout the parser relies on: national columns, regional
// rows with "Wiki hii"/"Wiki iliyopita", a merged regional row, and the
// cooperative table with the Katavi/Mpimbwe/LATCU sale.
const BULLETIN_TEXT = `
Jamhuri ya Muungano wa Tanzania
Wizara ya Kilimo
Taarifa ya Wiki ya Mwenendo wa Bei za Mazao                 30 Novemba – 04 Desemba, 2026
Jedwali 1: Wastani wa bei za jumla Kitaifa (TZS/ kilo)
Wiki iliyopita
Wiki hii
Wiki
Mahindi
Mchele
Maharage
Mtama
Uwele
Ulezi
Viazi mviringo
Wiki hii
800
2,300
3,300
1,400
1,600
1,900
1,100
Wiki iliyopita
700
2,300
3,000
1,400
1,700
2,000
1,100
Badiliko
▲
14.3%
►
0.0%
Ujumbe Mkuu
Bei za mahindi zimeongezeka kwa asilimia 14.3.

2
Jedwali 2: Wastani wa bei za jumla kwa Mikoa (TZS/ kilo)
MkoaWikiMahindiMcheleMaharageMtamaUweleUleziViazi mviringo
DodomaWiki hii700                          2,500                     3,600                            700                               700                     1,900                       1,100
Wiki iliyopita700                          2,500                     2,900                            600                               600                     1,700                        1,100
ArushaWiki hii700                          -                          3,200                             1,100                             -                      1,800                       -
TaboraWiki hii600                          2,200                     4,100                                   1,900 1,900                       2,200 1,200
KataviWiki hii-                            -                          -                                 -                                 -                      -                          -

3
Jedwali 4: Mauzo ya Mbaazi kwa msimu wa 2026/2027 hadi kufikia tarehe 20 Novemba, 2026
 Mkoa  Halmashauri (LGA)  Chama kikuu  Bei ya chini
SimiyuBariadi DCSIMCU1,270.00       1,810.00        1,504.84               3,623,512.00           6,077,348,948.80
Bariadi TCSIMCU1,280.00       1,810.00        1,525.56               1,127,665                1,937,560,476.35
MbeyaBusokeloRUCU11,540.00     14,640.00      12,707.22             2,569,700                34,491,071,153.00
Jumla ndogo8,513,330               113,634,695,237.00
KataviMpimbweLATCU1,170.00       1,210.00        1,190.00               129,039                   185,006,656.90
Jumla ndogo129,039                  185,006,656.90
`;

test('reads the national table in bulletin column order', () => {
  const parsed = parseBulletin(BULLETIN_TEXT);
  assert.deepStrictEqual(parsed.crops, [
    'Mahindi', 'Mchele', 'Maharage', 'Mtama', 'Uwele', 'Ulezi', 'Viazi mviringo',
  ]);
  assert.strictEqual(parsed.nationalPrices.length, 7);

  const maize = parsed.nationalPrices.find((row) => row.crop === 'Mahindi');
  assert.strictEqual(maize.thisWeek, 800);
  assert.strictEqual(maize.lastWeek, 700);

  const rice = parsed.nationalPrices.find((row) => row.crop === 'Mchele');
  assert.strictEqual(rice.thisWeek, 2300);
});

test('derives the paddy price from milled rice at 65% conversion', () => {
  const parsed = parseBulletin(BULLETIN_TEXT);
  assert.strictEqual(parsed.derivedPrices.length, 1);
  assert.strictEqual(parsed.derivedPrices[0].crop, 'Mpunga');
  assert.strictEqual(parsed.derivedPrices[0].price, Math.round(2300 * 0.65));
});

test('parses regional rows, keeps "-" as missing and skips unreadable rows', () => {
  const parsed = parseBulletin(BULLETIN_TEXT);
  const dodoma = parsed.regional.find((row) => row.region === 'Dodoma');
  assert.ok(dodoma, 'Dodoma should parse');
  assert.strictEqual(dodoma.prices.Mahindi, 700);
  assert.strictEqual(dodoma.previous.Mahindi, 700);
  assert.strictEqual(dodoma.prices.Maharage, 3600);
  assert.strictEqual(dodoma.previous.Maharage, 2900);

  const arusha = parsed.regional.find((row) => row.region === 'Arusha');
  assert.ok(arusha, 'Arusha should parse');
  assert.strictEqual(arusha.prices.Mahindi, 700);
  assert.strictEqual(arusha.prices.Mchele, undefined, '"-" means no price');

  // Tabora's cells are merged in the PDF ("1,900 1,900" sits in one column
  // gap): the row must be skipped, not shifted.
  assert.strictEqual(parsed.regional.find((row) => row.region === 'Tabora'), undefined);
  const tabora = parsed.regionalSkipped.find((row) => row.region === 'Tabora');
  assert.ok(tabora, 'Tabora should be reported, not published');
  assert.strictEqual(tabora.reason, 'merged');
});

test('carries the region forward and reads decimal kilogram values', () => {
  const parsed = parseBulletin(BULLETIN_TEXT);
  const simiyu = parsed.cooperative.sales.filter((sale) => sale.region === 'Simiyu');
  assert.strictEqual(simiyu.length, 2, 'both Simiyu rows belong to Simiyu');

  const first = simiyu.find((sale) => sale.coop === 'DCSIMCU');
  assert.ok(first, 'the row with a decimal kilogram value should parse');
  assert.strictEqual(first.council, 'Bariadi');
  assert.strictEqual(first.kilograms, 3623512);

  // Rows after the first one only print the council, not the region.
  const second = simiyu.find((sale) => sale.coop === 'TCSIMCU');
  assert.strictEqual(second.region, 'Simiyu');
  assert.strictEqual(second.council, 'Bariadi');
});

test('parses the Katavi cooperative sale from the mbaazi table', () => {
  const parsed = parseBulletin(BULLETIN_TEXT);
  const katavi = parsed.cooperative.sales.find((sale) => sale.region === 'Katavi');
  assert.ok(katavi, 'Katavi sale should parse');
  assert.strictEqual(katavi.council, 'Mpimbwe');
  assert.strictEqual(katavi.coop, 'LATCU');
  assert.strictEqual(katavi.crop, 'Mbaazi');
  assert.strictEqual(katavi.min, 1170);
  assert.strictEqual(katavi.max, 1210);
  assert.strictEqual(katavi.average, 1190);
  assert.strictEqual(katavi.kilograms, 129039);
  assert.ok(Math.abs(katavi.value - 185006656.9) < 1);
});

test('reads the week label from the bulletin header', () => {
  const parsed = parseBulletin(BULLETIN_TEXT);
  assert.strictEqual(parsed.period.label, '30 Novemba – 04 Desemba, 2026');
  assert.strictEqual(parsed.period.end.getUTCDate(), 4);
  assert.strictEqual(parsed.period.end.getUTCMonth(), 11);
});

test('price rows carry the source, week and previous week', () => {
  const parsed = parseBulletin(BULLETIN_TEXT);
  const rows = buildPriceRows(parsed, new Date('2026-12-08T09:00:00Z'));

  const maizeRows = rows.filter(
    (row) => row.cropName === 'Mahindi' && row.region === 'Tanzania',
  );
  assert.strictEqual(maizeRows.length, 2, 'this week and previous week');
  assert.ok(maizeRows.every((row) => row.source === 'kilimo.go.tz'));
  assert.strictEqual(maizeRows[0].category, 'cereals');
  assert.strictEqual(maizeRows[0].dateRecorded.getUTCDate(), 4);
  assert.strictEqual(maizeRows[1].dateRecorded.getUTCDate(), 27);

  const katavi = rows.find((row) => row.district === 'Mpimbwe');
  assert.ok(katavi, 'Katavi district row should exist');
  assert.strictEqual(katavi.region, 'Katavi');
  assert.strictEqual(katavi.pricePerUnit, 1190);
  assert.strictEqual(katavi.category, 'legumes');
});

test('payload matches the shape the mobile app consumes', () => {
  const parsed = parseBulletin(BULLETIN_TEXT);
  const payload = buildPayload(parsed, {
    fetchedAt: new Date('2026-12-08T09:00:00Z'),
    title: 'Mwenendo wa Bei',
    url: 'https://www.kilimo.go.tz/uploads/documents/sw-1-x.pdf',
    pages: 9,
  });

  assert.strictEqual(payload.priceContext.unit, 'kg');
  assert.strictEqual(payload.priceContext.year, 2026);
  assert.strictEqual(payload.nationalPrices[0].crop, 'Mahindi');
  assert.strictEqual(payload.nationalPrices[0].thisWeek, 800);
  assert.ok(Array.isArray(payload.regionalPrices));
  assert.ok(payload.cooperativeSales.some((sale) => sale.region === 'Katavi'));
  assert.ok(payload.benchmarks.length > 0);
  assert.ok(payload.sources.some((source) => source.institution === 'NBS / OCGS'));
  assert.strictEqual(payload.document.pageCount, 9);
  assert.match(payload.document.url, /kilimo\.go\.tz/);
});
