import he from "he";

const BLOCK_TAGS = /<\/?(?:p|div|br|h[1-6]|ul|ol|table|tr|section|article|header|footer|blockquote|hr)\b[^>]*>/gi;

/**
 * Converts posting HTML to plain text with one paragraph or list item per line.
 * Lines matter: Claude cites them verbatim, and citations are checked against this text.
 */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    // Swallow block tags opening inside a list item (<li><p>…) so the bullet stays on the item's line.
    .replace(/<li\b[^>]*>(?:\s*<(?:p|div|span|strong|b)\b[^>]*>)*/gi, "\n- ")
    .replace(/<\/li>/gi, "\n")
    .replace(BLOCK_TAGS, "\n")
    .replace(/<\/?(?:span|td|th)\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, "");
  return he
    .decode(text)
    .split("\n")
    .map((line) => line.replace(/[\s ]+/g, " ").trim())
    .filter((line) => line !== "" && line !== "-")
    .join("\n");
}

/** Lowercase, straight quotes, single spaces: the form used for hashing and quote matching. */
export function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
