import type { DigestEmail } from "./digest";

export type Delivery = { delivered: boolean; id?: string; preview?: DigestEmail };

/** Somewhere a rendered digest can go: Gmail (the worker), or the screen (the demo). */
export interface Notifier {
  readonly name: string;
  /** Who receives it, for the record. */
  readonly recipient: string;
  deliver(email: DigestEmail): Promise<Delivery>;
}

/** Shows the digest instead of sending it. The demo's only notifier: it never sends email. */
export class DigestPreview implements Notifier {
  readonly name = "preview";
  readonly recipient = "screen";
  last: DigestEmail | null = null;
  async deliver(email: DigestEmail): Promise<Delivery> {
    this.last = email;
    return { delivered: false, preview: email };
  }
}
