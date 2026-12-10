import { expect, it, vi } from "vitest";
import type { CoreTransport } from "../transport/CoreTransport.js";
import { bookPeriods, exportBooks, poundsToPence } from "./records.js";

it("converts decimal GBP to integer pence without rounding or accepting exponents", () => {
  expect(poundsToPence("12.99")).toBe(1299);
  expect(poundsToPence("0.1")).toBe(10);
  expect(poundsToPence("15")).toBe(1500);
  for (const amount of ["15.001", "1e3", "-1", ""]) expect(() => poundsToPence(amount)).toThrow();
});

it("uses the business day in London for month and tax year totals", () => {
  expect(bookPeriods(new Date("2026-04-05T23:10:00Z"))).toEqual({
    month: { from: "2026-04-01", to: "2026-04-06" },
    taxYear: { from: "2026-04-06", to: "2027-04-05" },
  });
});

it("fetches the selected CSV range through the authenticated transport", async () => {
  const request = vi
    .fn<CoreTransport["request"]>()
    .mockResolvedValue({ status: 200, body: "date,kind\r\n" });
  const transport = { request, subscribe: vi.fn() };
  await expect(exportBooks(transport, { from: "2026-12-01" })).resolves.toBe("date,kind\r\n");
  expect(request).toHaveBeenCalledWith("GET", "/business/books.csv?from=2026-12-01");
});
