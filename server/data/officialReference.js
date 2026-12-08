/**
 * Reference metadata for the official Tanzanian sources behind the app.
 *
 * Everything here is a documented figure from a named institution and year
 * (AASS 2024/25, TMX/TCDC/NBS/BoT, Ministry of Agriculture). Prices are NOT
 * stored here: they are fetched from the Ministry's weekly bulletin by
 * `services/officialSources.service.js`. This module only carries the registry
 * of institutions and the annual statistics that no public API publishes.
 */

// Institutions and documents the app benchmarks against, with links.
const SOURCE_REGISTRY = [
  {
    institution: 'NBS / OCGS',
    document: 'Annual Agricultural Sample Survey (AASS) 2024/25',
    scope: 'Kitaifa, mkoa',
    year: '2024/25',
    contents: 'Kaya, mashamba, mazao, pembejeo, mifugo, majanga, ugani',
    url: 'https://www.nbs.go.tz/',
  },
  {
    institution: 'NBS',
    document: 'Tanzania in Figures 2024',
    scope: 'Kitaifa',
    year: '2024',
    contents: 'Biashara ya nje: mauzo TZS 22,585bn; korosho, tumbaku, kahawa, pamba',
    url: 'https://www.nbs.go.tz/uploads/statistics/documents/en-1751295876-2024_Tanzania_in_Figure_Engl.pdf',
  },
  {
    institution: 'NBS',
    document: 'Statistical Abstract 2024',
    scope: 'Kitaifa',
    year: '2024',
    contents: 'Takwimu za sekta, biashara, usafirishaji, mawasiliano',
    url: 'https://www.nbs.go.tz/uploads/statistics/documents/en-1762949235-Statistical%20Abstract%202024.pdf',
  },
  {
    institution: 'Wizara ya Kilimo',
    document: 'Mwenendo wa Bei / Weekly Market Bulletin (kila wiki)',
    scope: 'Kitaifa + mikoa',
    year: 'Wiki',
    contents: 'Bei za jumla TZS/kg kwa mazao makuu; bei kwa kila mkoa; mauzo ya ushirika',
    url: 'https://www.kilimo.go.tz/',
  },
  {
    institution: 'Wizara ya Kilimo',
    document: 'Agriculture Annual Report 2023/2024',
    scope: 'Kitaifa',
    year: '2023/24',
    contents: 'Tani 1.66m zenye TZS 1.98 trilioni ziliuzwa kupitia ushirika; ATMIS, MIS, WRS, TMX',
    url: 'https://www.kilimo.go.tz/uploads/documents/en-1747227277-Agriculture%20Annual%20Report%202023%20-%202024%20compressed.pdf',
  },
  {
    institution: 'Wizara ya Kilimo',
    document: 'Public Warehouse Utilization Guideline 2024',
    scope: 'Kitaifa',
    year: '2024',
    contents: 'Utaratibu wa maghala ya umma na Warehouse Receipt System',
    url: 'https://www.kilimo.go.tz/uploads/documents/sw-1736445972-Public_Warehouse_Utilization_Guideline_2024[1].pdf',
  },
  {
    institution: 'TCDC (Ushirika)',
    document: 'Taarifa ya Takwimu za Ushirika Julai–Desemba 2024',
    scope: 'Tanzania Bara, mkoa/halmashauri',
    year: '2024',
    contents: 'Vyama 7,820; AMCOS 4,533; SACCOS 2,135; vyama vya wanawake 50',
    url: 'https://www.ushirika.go.tz/uploads/Statistical_bulletin_Julai_-_Dec__2024_(2).pdf',
  },
  {
    institution: 'TCDC',
    document: 'Statistical Cooperative Report 2022/23',
    scope: 'Tanzania Bara',
    year: '2022/23',
    contents: 'Mgawanyo wa vyama kwa halmashauri, wanachama, mali, mauzo',
    url: 'https://www.ushirika.go.tz/uploads/Statistical_Cooperative_Report_July_%E2%80%93_January_2023_FY_2022-2023.pdf',
  },
  {
    institution: 'Wizara ya Fedha',
    document: 'Economic Survey 2025',
    scope: 'Kitaifa',
    year: '2025',
    contents: 'TMX: tani 1,126,107 zenye TZS 2,944.78 bilioni; ushuru TZS 60.0 bilioni',
    url: 'https://www.mof.go.tz/uploads/documents/en-1786082704-ECONOMIC%20SURVEY,%202025.pdf',
  },
  {
    institution: 'TMX / CMSA',
    document: 'Warehouse Receipt System – TMX',
    scope: 'Kitaifa',
    year: '2016–2026',
    contents: 'Muundo wa soko la bidhaa, WRS, udhibiti',
    url: 'https://www.cmsa.go.tz/',
  },
  {
    institution: 'Benki Kuu (BoT) / FSDT',
    document: 'FinScope Tanzania 2023 + Annual Financial Inclusion Report',
    scope: 'Kitaifa',
    year: '2023–2025',
    contents: 'Ujumuishi wa kifedha 76%; mobile money 72%; akaunti hai 75.8m (2025)',
    url: 'https://www.fsdt.or.tz/finscope/',
  },
  {
    institution: 'TCRA',
    document: 'Communications Statistics Report (robo mwaka)',
    scope: 'Kitaifa',
    year: 'Des 2025',
    contents: 'SIM 106.9m; intaneti 58.1m; smartphone 28.5m',
    url: 'https://tcra.go.tz/publications/statistics',
  },
  {
    institution: 'COSTECH',
    document: 'Research Clearance Guidelines',
    scope: 'Kitaifa',
    year: '2024/2025',
    contents: 'Kibali cha utafiti; maombi angalau siku 60 kabla',
    url: 'https://rclearance.or.tz/',
  },
  {
    institution: 'Ofisi ya Waziri Mkuu (PMO-RALG)',
    document: 'Research & Innovation Guideline',
    scope: 'Kitaifa',
    year: '2025',
    contents: 'Utafiti wa Halmashauri/Mikoa unahitaji kibali; data za kiasi zinahitaji NBS',
    url: 'https://www.pmo.go.tz/',
  },
  {
    institution: 'PDPC',
    document: 'Personal Data Protection Act 2022 (GN 395B)',
    scope: 'Kitaifa',
    year: '2022/2023',
    contents: 'Usajili wa data controller/processor; kanuni za ukusanyaji na uhifadhi',
    url: 'https://www.pdpc.go.tz/',
  },
  {
    institution: 'BRELA',
    document: 'Business registration (ORS)',
    scope: 'Kitaifa',
    year: '2026',
    contents: 'Usajili wa kampuni na leseni za biashara',
    url: 'https://www.brela.go.tz/',
  },
  {
    institution: 'COPRA',
    document: 'Udhibiti wa nafaka na mazao mchanganyiko',
    scope: 'Kitaifa',
    year: '2026',
    contents: 'Leseni za wanunuzi, maghala, ubora na ushuru wa mazao',
    url: 'https://www.copra.go.tz/',
  },
  {
    institution: 'TARI / TOSCI',
    document: 'Mbegu, teknolojia na uthibitisho wa mbegu',
    scope: 'Kitaifa',
    year: '2024–2026',
    contents: 'Aina za mbegu zilizothibitishwa, mapendekezo ya kilimo',
    url: 'https://www.tari.go.tz/',
  },
  {
    institution: 'FAO / World Bank',
    document: 'FAOSTAT, LSMS, ripoti za kilimo',
    scope: 'Kitaifa',
    year: '2020–2025',
    contents: 'Uzalishaji, biashara, umaskini, matumizi ya kaya',
    url: 'https://www.fao.org/faostat/',
  },
];

// Annual market statistics published by TMX/TCDC/NBS/BoT and AASS 2024/25.
const BENCHMARKS = [
  { label: 'TMX 2025', value: 'Tani 1,126,107', detail: 'TZS 2,944.78 bilioni · ushuru wa halmashauri TZS 60.0 bilioni', source: 'Economic Survey 2025' },
  { label: 'TMX 2024', value: 'Tani 716,186', detail: 'TZS 2,624.58 bilioni', source: 'Economic Survey 2025' },
  { label: 'Mauzo kupitia ushirika 2023/24', value: 'Tani 1.66 milioni', detail: 'TZS 1.98 trilioni', source: 'Wizara ya Kilimo, Annual Report 2023/24' },
  { label: 'Vyama vya ushirika', value: '7,820', detail: 'AMCOS 4,533 · SACCOS 2,135 · Des 2024', source: 'TCDC' },
  { label: 'Mauzo ya nje 2024', value: 'TZS 22,585 bilioni', detail: 'Korosho 1,401.1bn · Tumbaku 1,329.0bn · Kahawa 759.5bn', source: 'NBS, Tanzania in Figures 2024' },
  { label: 'Ujumuishi wa kifedha', value: '76%', detail: 'Mobile money 72% · akaunti hai 75.8m (2025)', source: 'FinScope 2023 / BoT' },
  { label: 'Kaya za kilimo — Katavi', value: '169,883', detail: '99.8% zinalima · 82.2% zinafuga mifugo', source: 'AASS 2024/25' },
  { label: 'Uzalishaji — Katavi', value: 'Tani 656,689', detail: 'Takriban 3.2% ya uzalishaji wa kitaifa', source: 'AASS 2024/25' },
  { label: 'Wastani wa shamba — Katavi', value: '1.21 ha', detail: 'Kitaifa 1.01 ha (median)', source: 'AASS 2024/25' },
  { label: 'Ziara ya ugani — Katavi', value: '16.1%', detail: 'Kitaifa 21.1% ya kaya zilizoulizwa', source: 'AASS 2024/25' },
  { label: 'Mauzo ya kati kwa kaya — Katavi', value: 'TZS 240,000', detail: '64.3% ya kaya zinauza mazao', source: 'AASS 2024/25' },
];

// Katavi production shares, AASS 2024/25.
const KATAVI_CROPS = [
  { crop: 'Mpunga', tons: 287875, share: 43.9 },
  { crop: 'Mahindi', tons: 282067, share: 43.0 },
  { crop: 'Karanga', tons: 40297, share: 6.1 },
  { crop: 'Viazi vitamu', tons: 10952, share: 1.7 },
  { crop: 'Nyanya', tons: 8790, share: 1.3 },
  { crop: 'Tumbaku', tons: 8348, share: 1.3 },
  { crop: 'Maharage', tons: 6975, share: 1.1 },
  { crop: 'Ufuta', tons: 5087, share: 0.8 },
  { crop: 'Pamba', tons: 2677, share: 0.4 },
  { crop: 'Alizeti', tons: 2601, share: 0.4 },
];

module.exports = { SOURCE_REGISTRY, BENCHMARKS, KATAVI_CROPS };
