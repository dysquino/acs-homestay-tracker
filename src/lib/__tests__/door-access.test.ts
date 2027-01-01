import {describe,it,expect} from "vitest";
import {doorCodeLabel,manilaLocalInput,parseManilaLocal} from "../door-access";
describe("door access management display",()=>{
  it("round-trips intended Manila datetime independently of the browser timezone",()=>{
    expect(parseManilaLocal("2027-01-13T11:30").toISOString()).toBe("2027-01-13T03:30:00.000Z");
    expect(manilaLocalInput("2027-01-12T16:00:00.000Z")).toBe("2027-01-13T00:00");
    expect(()=>parseManilaLocal("2027-02-30T11:00")).toThrow();
    expect(()=>parseManilaLocal("2027-01-13T25:00")).toThrow();
  });
  it("uses clear pending, in-use, and revocation status labels",()=>{
    expect(doorCodeLabel("SYNCING")).toBe("Waiting for lock");expect(doorCodeLabel("EDIT_SYNCING")).toBe("Waiting for lock");expect(doorCodeLabel("IN_USE")).toBe("In use");expect(doorCodeLabel("REVOKING")).toBe("Revocation pending");
  });
});
