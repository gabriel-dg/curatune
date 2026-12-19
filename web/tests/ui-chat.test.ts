import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentError, type ChatMessage, type Completion } from "../src/agent/llm";
import { SpotifyClient } from "../src/spotify/http";
import { MemoryStore } from "../src/storage/kv";
import { ActivityLog } from "../src/ui/activity";
import { ChatView } from "../src/ui/chat";
import { LlmSettings, type ProviderOption } from "../src/ui/llm-providers";
import { DismissedNotices } from "../src/ui/notice-prefs";
import { FakeDocument, FakeElement, FakeWakeLock, settle } from "./fake-dom";
import { buildFixture, FakeSpotify } from "./fake-spotify";
import { MemoryStorage, noSleep } from "./helpers";

type Step = () => Completion | Promise<Completion>;

const PROMPT = "A long prompt\nwith two lines";
const LOST = new AgentError("LLM_UNREACHABLE", "The connection was lost.");

const answer = (content: string): Step => () => ({ content, toolCalls: [], finishReason: "stop", usage: null });
const call = (...calls: [name: string, args: unknown][]): Step => () => ({
  content: "",
  toolCalls: calls.map(([name, args], i) => ({ id: `c${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } })),
  finishReason: "tool_calls",
  usage: null,
});
const fail = (error: Error = LOST): Step => () => {
  throw error;
};

let doc: FakeDocument;
let wakeLock: FakeWakeLock;
let clipboard: { writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>> };

beforeEach(() => {
  doc = new FakeDocument();
  wakeLock = new FakeWakeLock();
  clipboard = { writeText: vi.fn(async (_text: string) => {}) };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { wakeLock, clipboard });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A chat on the page whose model replays `script`, recording the conversation each call received. */
function openChat(...script: Step[]) {
  const seen: ChatMessage[][] = [];
  const provider: ProviderOption = {
    id: "local", name: "Local", label: "Local · m", model: "m", hosted: false, requiresKey: false, keyId: null, host: "llm.test",
    create: () => ({
      complete: async (messages) => {
        seen.push(structuredClone(messages));
        return script.shift()!();
      },
    }),
  };
  const client = new SpotifyClient({ accessToken: async () => "token" }, { fetch: new FakeSpotify(buildFixture()).fetch, sleep: noSleep });
  const chat = new ChatView({
    providers: [provider],
    settings: new LlmSettings(new MemoryStorage()),
    ctx: { client, createdPlaylists: new Set() },
    backups: new MemoryStore(),
    activity: new ActivityLog(),
    dismissedNotices: new DismissedNotices(null),
  });
  const page = chat.element as unknown as FakeElement;
  doc.body.append(page);
  const input = (chat as unknown as { input: FakeElement }).input;
  const send = (text: string) => {
    input.value = text;
    return chat.send();
  };
  const idle = () => vi.waitFor(() => expect(input.disabled).toBe(false));
  const retry = () => {
    page.querySelector(".retry")!.click();
    return idle();
  };
  const bubbles = () => page.querySelectorAll(".bubble").map((b) => b.textContent);
  return { chat, page, input, seen, send, retry, bubbles };
}

const userMessages = (messages: ChatMessage[]) => messages.filter((m) => m.role === "user").map((m) => m.content);

describe("retrying a failed turn", () => {
  it("sends the same prompt again without repeating it in the conversation or on screen", async () => {
    const { page, input, seen, send, retry, bubbles } = openChat(call(["playlists_list", {}]), fail(), answer("Done."), answer("Sure."));
    await send(PROMPT);
    const card = page.querySelector(".error-card")!;
    expect(card.textContent).toContain("(LLM_UNREACHABLE) This message was not kept in the conversation.");
    expect(card.querySelector(".retry")!.textContent).toBe("Retry");

    input.value = "a draft";
    await retry();
    expect(userMessages(seen[2]!)).toEqual([PROMPT]);
    expect(seen[2]).toHaveLength(2);
    expect(bubbles()).toEqual([PROMPT]);
    expect(page.querySelector(".error-card")).toBeNull();
    expect(page.querySelector(".assistant")!.textContent).toContain("Done.");
    expect(input.value).toBe("a draft");

    await send("Next");
    expect(userMessages(seen[3]!)).toEqual([PROMPT, "Next"]);
  });

  it("can fail and be retried again, one Retry at a time", async () => {
    const { page, seen, send, retry, bubbles } = openChat(fail(), fail(), answer("Done."));
    await send(PROMPT);
    await retry();
    expect(page.querySelectorAll(".retry")).toHaveLength(1);
    await retry();
    expect(userMessages(seen[2]!)).toEqual([PROMPT]);
    expect(bubbles()).toEqual([PROMPT]);
  });

  it("keeps the playlist the message was about", async () => {
    const { chat, seen, send, retry } = openChat(fail(), answer("Done."));
    chat.setContext({ id: "PlaylistIdForTests0001", name: "First" });
    await send(PROMPT);
    chat.setContext({ id: "PlaylistIdForTests0002", name: "Second" });
    await retry();
    expect(userMessages(seen[1]!)).toEqual(userMessages(seen[0]!));
    expect(userMessages(seen[1]!)[0]).toContain("PlaylistIdForTests0001");
  });

  it("is offered only for the last message", async () => {
    const { page, send } = openChat(fail(), answer("Done."));
    await send(PROMPT);
    await send("Something else");
    expect(page.querySelector(".error-card")).not.toBeNull();
    expect(page.querySelector(".retry")).toBeNull();
  });

  it("is not offered after a write, which it could repeat", async () => {
    const kept = openChat(call(["playlist_create", { name: "Fresh" }]), fail());
    await kept.send(PROMPT);
    expect(kept.page.querySelector(".error-card")!.textContent).toContain("The conversation keeps the writes already made.");
    expect(kept.page.querySelector(".retry")).toBeNull();

    // Stopped between a write and the end of its step: the message is dropped, but the write was made.
    const dropped = openChat(call(["playlist_create", { name: "Fresh" }], ["playlists_list", {}]));
    dropped.chat.onWrite = () => (dropped.chat as unknown as { controller: AbortController }).controller.abort();
    await dropped.send(PROMPT);
    expect(dropped.page.querySelector(".muted-card")!.textContent).toContain("This message was not kept in the conversation.");
    expect(dropped.page.querySelector(".retry")).toBeNull();
  });
});

describe("the screen wake lock during a turn", () => {
  it.each<[string, Step, string]>([
    ["succeeds", answer("Done."), ".assistant"],
    ["fails", fail(), ".error-card"],
  ])("is held while the turn runs and released when it %s", async (_name, end, shown) => {
    let heldDuring = -1;
    const { page, send } = openChat(async () => {
      await settle();
      heldDuring = wakeLock.held;
      return end();
    });
    expect(wakeLock.requests).toBe(0);
    await send(PROMPT);
    await settle();
    expect(heldDuring).toBe(1);
    expect(wakeLock.held).toBe(0);
    expect(page.querySelector(shown)).not.toBeNull();
  });

  it("never breaks the turn when refused or unsupported", async () => {
    wakeLock.gate = async () => {
      throw new DOMException("Not allowed", "NotAllowedError");
    };
    const { page, send } = openChat(answer("One."), answer("Two."));
    await send(PROMPT);
    vi.stubGlobal("navigator", {});
    await send(PROMPT);
    expect(page.querySelectorAll(".assistant")).toHaveLength(2);
    expect(page.querySelector(".error-card")).toBeNull();
  });
});

describe("copying a prompt", () => {
  /** The Copy button under the user's message, after a turn about a playlist. */
  async function promptButton() {
    const { chat, page, send } = openChat(answer("Done."));
    chat.setContext({ id: "PlaylistIdForTests0001", name: "First" });
    await send(PROMPT);
    return page.querySelector(".user")!.querySelector(".msg-actions")!.childNodes[0] as FakeElement;
  }

  it("copies exactly what the user wrote and says so for a moment", async () => {
    const button = await promptButton();
    expect(button.attributes.get("aria-label")).toBe("Copy message");
    vi.useFakeTimers();
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(clipboard.writeText.mock.calls).toEqual([[PROMPT]]);
    expect(button.textContent).toBe("Copied");
    await vi.advanceTimersByTimeAsync(1500);
    expect(button.textContent).toBe("");
    expect(button.attributes.get("aria-label")).toBe("Copy message");
  });

  it("falls back to a selection when the Clipboard API is missing or refuses", async () => {
    const button = await promptButton();
    const nodes = doc.body.childNodes.length;
    clipboard.writeText.mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"));
    button.click();
    await settle();
    vi.stubGlobal("navigator", {});
    button.click();
    await settle();
    expect(doc.copied).toEqual([PROMPT, PROMPT]);
    expect(button.textContent).toBe("Copied");
    expect(doc.body.childNodes).toHaveLength(nodes);
  });

  it("does not claim a copy that failed", async () => {
    const button = await promptButton();
    vi.stubGlobal("navigator", {});
    doc.allowCopy = false;
    button.click();
    await settle();
    expect(button.textContent).toBe("");
  });
});
