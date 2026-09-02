export const DEFAULT_TIME_ZONE = "Asia/Seoul";

export type LocalDateParts = { year: number; month: number; day: number };

export function getLocalDateParts(date = new Date(), timeZone = DEFAULT_TIME_ZONE): LocalDateParts {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
    const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
    return { year: values.year, month: values.month, day: values.day };
}

export function formatLocalDate(date = new Date(), timeZone = DEFAULT_TIME_ZONE): string {
    return formatDateParts(getLocalDateParts(date, timeZone), "-");
}

export function formatDateParts(parts: LocalDateParts, separator = "."): string {
    return [String(parts.year).padStart(4, "0"), String(parts.month).padStart(2, "0"), String(parts.day).padStart(2, "0")].join(separator);
}

export function addLocalDays(parts: LocalDateParts, amount: number): LocalDateParts {
    const value = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + amount, 12));
    return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() };
}

export function getLocalWeekday(parts: LocalDateParts): number {
    return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12)).getUTCDay();
}

export function isValidMonthDay(month: number, day: number, referenceYear = 2000): boolean {
    const value = new Date(Date.UTC(referenceYear, month - 1, day, 12));
    return value.getUTCFullYear() === referenceYear && value.getUTCMonth() + 1 === month && value.getUTCDate() === day;
}
