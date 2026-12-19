import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepScreenAwake } from "../src/ui/wake-lock";
import { FakeDocument, FakeWakeLock, settle } from "./fake-dom";

let doc: FakeDocument;
let wakeLock: FakeWakeLock;

beforeEach(() => {
  doc = new FakeDocument();
  wakeLock = new FakeWakeLock();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { wakeLock });
});
afterEach(() => vi.unstubAllGlobals());

describe("keepScreenAwake", () => {
  it("holds a lock until released, and leaves no listener behind", async () => {
    const release = keepScreenAwake();
    await settle();
    expect(wakeLock.held).toBe(1);
    release();
    release();
    await settle();
    expect(wakeLock.held).toBe(0);
    expect(doc.listenerCount("visibilitychange")).toBe(0);
  });

  it("releases a lock granted only after the work ended", async () => {
    let grant = () => {};
    wakeLock.gate = () => new Promise((resolve) => (grant = resolve));
    keepScreenAwake()();
    grant();
    await settle();
    expect(wakeLock.locks).toHaveLength(1);
    expect(wakeLock.held).toBe(0);
  });

  it("asks again when the page is back, only if the browser dropped the lock and the work goes on", async () => {
    const release = keepScreenAwake();
    await settle();
    doc.setVisibility("visible");
    await settle();
    expect(wakeLock.requests).toBe(1);

    await wakeLock.locks[0]!.release();
    doc.setVisibility("hidden");
    await settle();
    expect(wakeLock.requests).toBe(1);
    doc.setVisibility("visible");
    await settle();
    expect(wakeLock.held).toBe(1);

    release();
    doc.setVisibility("visible");
    await settle();
    expect(wakeLock.requests).toBe(2);
    expect(wakeLock.held).toBe(0);
  });

  it("keeps overlapping holds apart", async () => {
    const first = keepScreenAwake();
    const second = keepScreenAwake();
    await settle();
    first();
    await settle();
    expect(wakeLock.held).toBe(1);
    second();
    await settle();
    expect(wakeLock.held).toBe(0);
  });

  it("does nothing, silently, when unsupported or refused", async () => {
    wakeLock.gate = async () => {
      throw new DOMException("Not allowed", "NotAllowedError");
    };
    const refused = keepScreenAwake();
    await settle();
    expect(() => refused()).not.toThrow();
    vi.stubGlobal("navigator", {});
    expect(() => keepScreenAwake()()).not.toThrow();
    await settle();
    expect(wakeLock.held).toBe(0);
  });
});
