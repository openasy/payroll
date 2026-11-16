import { describe, expect, it } from "vitest";
import { decimalText, iban, maskIban, moneyText, ofRate, parseAmount, parseRate, rateText, tckn, vkn } from "./money.ts";

describe("money", () => {
  it("reads rates to four decimals and writes them back", () => {
    expect(parseRate("14%")).toBe(140000);
    expect(parseRate("0.759%")).toBe(7590);
    expect(parseRate("20,75 %")).toBe(207500);
    expect(parseRate(7.5)).toBe(75000);
    expect(parseRate("0.12345%")).toBeNull();
    expect(parseRate("abc")).toBeNull();
    expect(rateText(7590)).toBe("0.759%");
    expect(rateText(207500, ",")).toBe("20,75%");
    expect(rateText(140000)).toBe("14%");
  });

  it("rounds a share of a rate half away from zero, once", () => {
    expect(ofRate(33030_00, 140000)).toBe(4624_20);
    expect(ofRate(33030_00, 217500)).toBe(7184_03);
    expect(ofRate(-1, 500000)).toBe(-1);
  });

  it("reads amounts as the file and people write them", () => {
    expect(parseAmount("33030.00")).toBe(3303000);
    expect(parseAmount("33.030,00")).toBe(3303000);
    expect(parseAmount("33,030.50")).toBe(3303050);
    expect(parseAmount("190000")).toBe(19000000);
    expect(parseAmount("190.000")).toBe(19000000);
    expect(parseAmount("26005,5 TL")).toBe(2600550);
    expect(parseAmount(85000)).toBe(8500000);
    expect(parseAmount("-1500")).toBe(-150000);
    expect(parseAmount("12.345.678")).toBe(1234567800);
    expect(parseAmount("1.2.3,4,5")).toBeNull();
  });

  it("writes kuruş for files and payslips", () => {
    expect(decimalText(123456)).toBe("1234.56");
    expect(decimalText(-5, ",")).toBe("-0,05");
    expect(moneyText(1234567, "tr")).toBe("12.345,67");
    expect(moneyText(1234567, "en")).toBe("12,345.67");
    expect(moneyText(-98, "de")).toBe("-0,98");
  });

  it("checks IBANs, T.C. kimlik and tax numbers by their digits", () => {
    expect(iban("TR33 0006 1005 1978 6457 8413 26")).toBe("TR330006100519786457841326");
    expect(iban("TR33 0006 1005 1978 6457 8413 27")).toBeNull();
    expect(iban("TR3300061005")).toBeNull();
    expect(maskIban("TR330006100519786457841326")).toBe("TR33 **** 1326");
    expect(tckn("12345678950")).toBe("12345678950");
    expect(tckn("12345678951")).toBeNull();
    expect(tckn("02345678950")).toBeNull();
    expect(vkn("1234567890")).toBe("1234567890");
    expect(vkn("1234567891")).toBeNull();
  });
});
