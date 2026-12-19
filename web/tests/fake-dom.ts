// Just enough of the DOM to run the chat in Node: elements, text, class selectors, events, the visibility of
// the page, and a clipboard. Only what src/ui/ uses; no layout, no parsing.

type Listener = (event: unknown) => void;

class Events {
  private readonly listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }
  dispatch(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type });
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class FakeText {
  parent: FakeElement | null = null;
  constructor(readonly textContent: string) {}
  remove(): void {
    this.parent?.detach(this);
  }
}

type FakeNode = FakeText | FakeElement;

export class FakeElement extends Events {
  parent: FakeElement | null = null;
  childNodes: FakeNode[] = [];
  className = "";
  hidden = false;
  disabled = false;
  value = "";
  title = "";
  placeholder = "";
  readonly attributes = new Map<string, string>();

  constructor(
    readonly tagName: string,
    private readonly root: FakeDocument,
  ) {
    super();
  }

  readonly classList = {
    add: (name: string) => void (this.className = [...new Set([...this.classes(), name])].join(" ")),
    remove: (name: string) => void (this.className = this.classes().filter((c) => c !== name).join(" ")),
  };

  private classes(): string[] {
    return this.className.split(/\s+/).filter(Boolean);
  }

  get isConnected(): boolean {
    return this === this.root.body || (this.parent?.isConnected ?? false);
  }

  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(text: string) {
    this.replaceChildren(...(text ? [text] : []));
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "hidden") this.hidden = true;
  }

  detach(node: FakeNode): void {
    this.childNodes = this.childNodes.filter((n) => n !== node);
    node.parent = null;
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const node of nodes) {
      if (node instanceof FakeElement && node.tagName === "#fragment") this.append(...node.childNodes);
      else this.insertBefore(typeof node === "string" ? new FakeText(node) : node, null);
    }
  }
  insertBefore(node: FakeNode, before: FakeNode | null): void {
    node.remove();
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    node.parent = this;
  }
  replaceChildren(...nodes: (FakeNode | string)[]): void {
    for (const node of [...this.childNodes]) this.detach(node);
    this.append(...nodes);
  }
  remove(): void {
    this.parent?.detach(this);
  }

  /** One class (".retry"), in document order. */
  querySelectorAll(selector: string): FakeElement[] {
    if (!/^\.[\w-]+$/.test(selector)) throw new Error(`fake-dom only knows one-class selectors, not ${selector}`);
    return this.childNodes.flatMap((n) =>
      n instanceof FakeElement ? [...(n.classes().includes(selector.slice(1)) ? [n] : []), ...n.querySelectorAll(selector)] : [],
    );
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  click(): void {
    if (!this.disabled) this.dispatch("click");
  }
  focus(): void {}
  scrollIntoView(): void {}
  setSelectionRange(start: number, end: number): void {
    this.root.selection = this.value.slice(start, end);
  }
}

export class FakeDocument extends Events {
  readonly body: FakeElement = new FakeElement("body", this);
  visibilityState: "visible" | "hidden" = "visible";
  selection = "";
  /** What execCommand("copy") put on the clipboard; set `allowCopy` to false to make it fail. */
  copied: string[] = [];
  allowCopy = true;

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  createDocumentFragment(): FakeElement {
    return new FakeElement("#fragment", this);
  }
  createTextNode(text: string): FakeText {
    return new FakeText(text);
  }
  execCommand(command: string): boolean {
    if (command !== "copy" || !this.allowCopy) return false;
    this.copied.push(this.selection);
    return true;
  }
  setVisibility(state: "visible" | "hidden"): void {
    this.visibilityState = state;
    this.dispatch("visibilitychange");
  }
}

/** navigator.wakeLock: every lock ever granted, and how many are still held. */
export class FakeWakeLock {
  readonly locks: { released: boolean; release(): Promise<void> }[] = [];
  requests = 0;
  /** Replace it to delay or refuse requests. */
  gate: () => Promise<void> = async () => {};

  async request(): Promise<{ released: boolean; release(): Promise<void> }> {
    this.requests++;
    await this.gate();
    const lock = {
      released: false,
      release: async () => {
        lock.released = true;
      },
    };
    this.locks.push(lock);
    return lock;
  }
  get held(): number {
    return this.locks.filter((l) => !l.released).length;
  }
}

/** Lets pending promise callbacks run. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
