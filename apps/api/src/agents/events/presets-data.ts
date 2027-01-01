export interface PresetEventDef {
  externalKey: string;
  title: string;
  category: "MACRO" | "OPTIONS_EXPIRY";
  impact: "HIGH" | "MEDIUM";
  symbols: string[];
  notes: string;
  startAtIso: string;
  preBufferMins: number;
  postWindowMins: number;
}

function nthWeekdayUtc(year: number, month0: number, weekday: number, n: number): number {
  const first = new Date(Date.UTC(year, month0, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return 1 + offset + (n - 1) * 7;
}

function lastWeekdayUtc(year: number, month0: number, weekday: number): number {
  const last = new Date(Date.UTC(year, month0 + 1, 0));
  const offset = (last.getUTCDay() - weekday + 7) % 7;
  return last.getUTCDate() - offset;
}

function et830ToUtcIso(year: number, month0: number, day: number): string {
  const isEdt =
    (month0 > 2 && month0 < 10) ||
    (month0 === 2 && day >= 14) ||
    (month0 === 10 && day < 7);
  const hour = isEdt ? "12" : "13";
  return `${year}-${String(month0 + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}T${hour}:30:00Z`;
}

export function build2027PresetEvents(): PresetEventDef[] {
  const events: PresetEventDef[] = [];

  // Verified Federal Reserve 2027 rate decisions (Nov 12, 2026 revised schedule)
  const fomcDates: Array<{ iso: string; sep: boolean }> = [
    { iso: "2027-01-27T19:00:00Z", sep: false },
    { iso: "2027-03-17T18:00:00Z", sep: true },
    { iso: "2027-04-28T18:00:00Z", sep: false },
    { iso: "2027-06-09T18:00:00Z", sep: true },
    { iso: "2027-07-28T18:00:00Z", sep: false },
    { iso: "2027-09-15T18:00:00Z", sep: true },
    { iso: "2027-11-17T19:00:00Z", sep: true },
  ];
  for (const f of fomcDates) {
    events.push({
      externalKey: `preset:fomc:${f.iso.slice(0, 10)}`,
      title: f.sep ? "FOMC Rate Decision + Projections (SEP)" : "FOMC Rate Decision",
      category: "MACRO",
      impact: "HIGH",
      symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"],
      notes: "Fed policy statement (14:00 ET) followed by Chair press conference 30m later.",
      startAtIso: f.iso,
      preBufferMins: 15,
      postWindowMins: 45,
    });
  }

  // Verified BLS 2027 US CPI release dates (08:30 ET)
  const cpiDates = [
    "2027-01-13T13:30:00Z",
    "2027-02-11T13:30:00Z",
    "2027-03-10T13:30:00Z",
    "2027-04-13T12:30:00Z",
    "2027-05-12T12:30:00Z",
    "2027-06-10T12:30:00Z",
    "2027-07-14T12:30:00Z",
    "2027-08-11T12:30:00Z",
    "2027-09-14T12:30:00Z",
    "2027-10-14T12:30:00Z",
    "2027-11-10T13:30:00Z",
    "2027-12-10T13:30:00Z",
  ];
  for (const iso of cpiDates) {
    events.push({
      externalKey: `preset:cpi:${iso.slice(0, 10)}`,
      title: "US CPI Inflation Release",
      category: "MACRO",
      impact: "HIGH",
      symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"],
      notes: "Monthly Consumer Price Index release (08:30 ET). High whipsaw risk on BTC & alts.",
      startAtIso: iso,
      preBufferMins: 15,
      postWindowMins: 30,
    });
  }

  // 2027 US Non-Farm Payrolls (Jobs Report): exact BLS Jan 8, 2027 + 1st Friday of Feb-Dec 2027
  for (let m = 0; m < 12; m++) {
    const day = m === 0 ? 8 : nthWeekdayUtc(2027, m, 5, 1);
    const iso = et830ToUtcIso(2027, m, day);
    events.push({
      externalKey: `preset:nfp:${iso.slice(0, 10)}`,
      title: "US Jobs Report (NFP)",
      category: "MACRO",
      impact: "HIGH",
      symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"],
      notes: "US Non-Farm Payrolls & unemployment release (08:30 ET).",
      startAtIso: iso,
      preBufferMins: 15,
      postWindowMins: 30,
    });
  }

  // Monthly BTC & ETH Options Expiry: last Friday of every month at 08:00 UTC
  for (let m = 0; m < 12; m++) {
    const day = lastWeekdayUtc(2027, m, 5);
    const iso = `2027-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}T08:00:00Z`;
    const isQuarterEnd = m === 2 || m === 5 || m === 8 || m === 11;
    events.push({
      externalKey: `preset:options:${iso.slice(0, 10)}`,
      title: isQuarterEnd ? "BTC & ETH Quarterly Options Expiry" : "BTC & ETH Monthly Options Expiry",
      category: "OPTIONS_EXPIRY",
      impact: isQuarterEnd ? "HIGH" : "MEDIUM",
      symbols: ["BTCUSDT", "ETHUSDT"],
      notes: "Deribit/exchange options settlement at 08:00 UTC.",
      startAtIso: iso,
      preBufferMins: 15,
      postWindowMins: 30,
    });
  }

  return events;
}
