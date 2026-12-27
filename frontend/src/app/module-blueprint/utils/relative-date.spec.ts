import { daysAgo, exactDate, relativeDate } from "./relative-date";

describe("relativeDate", () => {
  const now = new Date(2026, 11, 26, 9, 0, 0);
  const at = (y: number, m: number, d: number, h = 12) =>
    new Date(y, m - 1, d, h);

  it("names today and yesterday by calendar day, not by 24 hours", () => {
    expect(relativeDate(at(2026, 12, 26, 1), "en", now)).toBe("today");
    // 10 hours ago, but the day before
    expect(relativeDate(at(2026, 12, 25, 23), "en", now)).toBe("yesterday");
  });

  it("counts days for a week, then weeks, months and years", () => {
    expect(relativeDate(at(2026, 12, 23), "en", now)).toBe("3 days ago");
    expect(relativeDate(at(2026, 12, 19), "en", now)).toBe("last week");
    expect(relativeDate(at(2026, 12, 5), "en", now)).toBe("3 weeks ago");
    expect(relativeDate(at(2026, 9, 20), "en", now)).toBe("3 months ago");
    expect(relativeDate(at(2024, 6, 1), "en", now)).toBe("2 years ago");
  });

  it("never says zero of the unit it has just switched to", () => {
    const back = (n: number) => new Date(2026, 11, 26 - n, 12);
    expect(relativeDate(back(7), "en", now)).toBe("last week");
    expect(relativeDate(back(30), "en", now)).toBe("last month");
    expect(relativeDate(back(31), "en", now)).toBe("last month");
    expect(relativeDate(back(365), "en", now)).toBe("last year");
    expect(relativeDate(back(366), "en", now)).toBe("last year");
  });

  it("reads a date in the future as today", () => {
    expect(relativeDate(at(2026, 12, 28), "en", now)).toBe("today");
  });

  it("accepts the ISO strings the API sends", () => {
    expect(relativeDate(at(2026, 12, 25).toISOString(), "en", now)).toBe(
      "yesterday",
    );
  });

  it("speaks the page's language without a translation file", () => {
    expect(relativeDate(at(2026, 12, 25), "ru", now)).toBe("вчера");
  });

  it("falls back to English for a locale Intl does not know", () => {
    expect(relativeDate(at(2026, 12, 25), "not a locale", now)).toBe(
      "yesterday",
    );
  });

  it("is empty for no date or an unreadable one", () => {
    expect(relativeDate(null, "en", now)).toBe("");
    expect(relativeDate("nonsense", "en", now)).toBe("");
    expect(daysAgo(undefined, now)).toBeNull();
  });
});

describe("exactDate", () => {
  it("is the local calendar date", () => {
    expect(exactDate(new Date(2026, 11, 5, 23, 30))).toBe("2026-12-05");
    expect(exactDate(null)).toBe("");
  });
});
