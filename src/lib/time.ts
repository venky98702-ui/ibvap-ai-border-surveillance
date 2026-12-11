/**
 * One time format for the whole console (DESIGN.md: The One Clock Rule).
 * 24-hour clock everywhere, so feed, table, timeline and top-bar times can be compared at a glance,
 * and unambiguous dates ("25 Nov 2026") instead of locale-dependent "11/25/26".
 */
const T = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const HM = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const D = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const DW = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });

const toDate = (v: string | number | Date) => (v instanceof Date ? v : new Date(v));

/** 15:22:58 */
export const formatTime = (v: string | number | Date) => T.format(toDate(v));
/** 15:22 */
export const formatTimeShort = (v: string | number | Date) => HM.format(toDate(v));
/** 25 Nov 2026 */
export const formatDate = (v: string | number | Date) => D.format(toDate(v));
/** 25 Nov 2026, 15:22:58 (or 15:22 with seconds=false) */
export const formatDateTime = (v: string | number | Date, seconds = true) =>
  `${formatDate(v)}, ${seconds ? formatTime(v) : formatTimeShort(v)}`;
/** Wed 25 Nov */
export const formatWeekday = (v: string | number | Date) => DW.format(toDate(v));
