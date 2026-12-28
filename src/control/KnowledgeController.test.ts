import { describe, expect, it } from "vitest";
import { KnowledgeController } from "./KnowledgeController";

describe("KnowledgeController path validation", () => {
    const controller = new KnowledgeController(["v1", "knowledge"]);
    const requirePath = (value: unknown, directory = false) =>
        (controller as any).requirePath(value, directory) as string;

    it("accepts Japanese punctuation and full-width characters in Markdown filenames", () => {
        expect(requirePath("wiki/02_情報基盤・サーバー・ネットワーク.md"))
            .toBe("wiki/02_情報基盤・サーバー・ネットワーク.md");
        expect(requirePath("wiki/入部/README.md"))
            .toBe("wiki/入部/README.md");
        expect(requirePath("wiki/案内（新入生向け）.md"))
            .toBe("wiki/案内（新入生向け）.md");
    });

    it("does not reject a literal percent sign after query decoding", () => {
        expect(requirePath("wiki/利用率100%.md")).toBe("wiki/利用率100%.md");
    });

    it("allows only the documented knowledge roots", () => {
        expect(requirePath("README.md")).toBe("README.md");
        expect(requirePath("wiki/入部", true)).toBe("wiki/入部");
        expect(requirePath("rule", true)).toBe("rule");
        expect(() => requirePath("raw/README.md")).toThrow();
        expect(() => requirePath("private/secret.md")).toThrow();
    });

    it("rejects traversal, separators, control characters, and non-Markdown files", () => {
        expect(() => requirePath("wiki/../secret.md")).toThrow();
        expect(() => requirePath("wiki\\secret.md")).toThrow();
        expect(() => requirePath("wiki/secret.txt")).toThrow();
        expect(() => requirePath("wiki/line\nbreak.md")).toThrow();
    });
});
