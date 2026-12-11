import { describe, expect, it } from "vitest";
import { distanceMeters, doorHoursProblem, doorOpenAt, nearDoor, weekdayOfDate } from "../src/index.js";

const week = (d: { open: number; close: number } | null) => Array.from({ length: 7 }, () => d);

describe("door hours and distance", () => {
  it("checks hours", () => {
    expect(doorHoursProblem(null)).toBeNull();
    expect(doorHoursProblem(week({ open: 300, close: 1380 }))).toBeNull();
    expect(doorHoursProblem(week({ open: 600, close: 600 }))).toMatch(/close after it opens/);
    expect(doorHoursProblem([{ open: 0, close: 1440 }])).toMatch(/each day/);
  });
  it("opens only within the day's hours", () => {
    const hours = week({ open: 300, close: 1380 });
    hours[0] = null; // closed Sundays
    expect(weekdayOfDate("2026-12-13")).toBe(0);
    expect(doorOpenAt(hours, "2026-12-13", 600)).toBe(false);
    expect(doorOpenAt(hours, "2026-12-14", 299)).toBe(false);
    expect(doorOpenAt(hours, "2026-12-14", 300)).toBe(true);
    expect(doorOpenAt(hours, "2026-12-14", 1379)).toBe(true);
    expect(doorOpenAt(hours, "2026-12-14", 1380)).toBe(false);
    expect(doorOpenAt(null, "2026-12-13", 30)).toBe(true);
  });
  it("measures distance and nearness, with accuracy capped", () => {
    // About 111 meters per 0.001 degree of latitude.
    expect(Math.round(distanceMeters(39.18, -96.57, 39.181, -96.57))).toBe(111);
    const door = { lat: 39.18, lng: -96.57, radiusMeters: 46 };
    expect(nearDoor(door, { lat: 39.1801, lng: -96.57, accuracyMeters: 10 })).toBe(true);
    expect(nearDoor(door, { lat: 39.181, lng: -96.57, accuracyMeters: 10 })).toBe(false);
    expect(nearDoor(door, { lat: 39.181, lng: -96.57, accuracyMeters: 80 })).toBe(true);
    expect(nearDoor(door, { lat: 39.19, lng: -96.57, accuracyMeters: 5000 })).toBe(false);
  });
});
