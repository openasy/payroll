import { describe, expect, it } from "vitest";
import { readTimeHours } from "./time.ts";
import { timePerson } from "./test-app.ts";

describe("Time's month", () => {
  it("is read in minutes and paid in hours, overtime and holiday work by kind", () => {
    expect(readTimeHours(timePerson("merve@example.com", "1201", { minutes: 7215, overtime: 90, holiday: 480, pending: 240 }))).toEqual({
      email: "merve@example.com",
      employeeId: "1201",
      hours: 12025,
      overtime: [
        { kind: "overtime", hours: 150 },
        { kind: "holiday", hours: 800 },
      ],
      pending: 400,
    });
  });

  it("names somebody, and leaves out what is not a whole number of minutes", () => {
    expect(readTimeHours({ minutes: 60 })).toBeNull();
    expect(readTimeHours({ email: "ali@example.com", employeeId: null, minutes: 1.5, overtime: -1 })).toEqual({
      email: "ali@example.com",
      employeeId: null,
      hours: 0,
      overtime: [],
      pending: 0,
    });
  });
});
