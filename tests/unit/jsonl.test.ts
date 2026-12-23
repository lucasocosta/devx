import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { SESSION_JSONL, decodeJsonl, encodeJsonl, isJsonl, sameJsonDocument } from "../../src/index.js";

const layout = { kind: "doc", fields: ["list", "map"] };
// Domínio completo de valores JSON, com Unicode arbitrário e chaves como "__proto__".
const json = fc.jsonValue({ maxDepth: 3, stringUnit: "binary" });
const key = fc.oneof(fc.constantFrom("__proto__", "constructor", "type", "key", "data", "end", "0", "10", "2", ""),
  fc.string({ unit: "binary" }));
const map = fc.array(fc.tuple(key, json), { maxLength: 8 })
  .map((entries) => JSON.parse(`{${entries.map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",")}}`) as object);
const doc = fc.record({
  type: json, format: json, data: json, end: json, other: json,
  list: fc.oneof(fc.array(json, { maxLength: 8 }), json),
  map: fc.oneof(map, json),
}, { requiredKeys: [] }).map((value) => JSON.parse(JSON.stringify(value)) as object);

describe("JSON Lines: propriedades do codec", () => {
  it("decode(encode(x)) = x byte a byte e o formato é canônico", () => {
    fc.assert(fc.property(doc, (value) => {
      const text = encodeJsonl(value, layout);
      const back = decodeJsonl(text, layout);
      expect(sameJsonDocument(back, value)).toBe(true);
      expect(encodeJsonl(back as object, layout)).toBe(text);
      expect(isJsonl(text, layout)).toBe(true);
    }), { numRuns: 5_000 });
  });

  it("cada linha é um JSON independente, sem separadores de linha ambíguos, e a contagem fecha", () => {
    fc.assert(fc.property(doc, (value) => {
      const text = encodeJsonl(value, layout);
      const lines = text.slice(0, -1).split("\n");
      const count = (field: unknown) => typeof field === "object" && field !== null ? Object.keys(field).length : 0;
      const { list, map: entries } = value as { list?: unknown; map?: unknown };
      expect(lines).toHaveLength(2 + count(list) + count(entries));
      expect(text).not.toMatch(/[\r\u0085\u2028\u2029]/);
      for (const line of lines) expect(typeof JSON.parse(line)).toBe("object");
    }), { numRuns: 2_000 });
  });

  it("recusa todos os prefixos próprios, exceto a ausência da última quebra de linha", () => {
    fc.assert(fc.property(doc, (value) => {
      const text = encodeJsonl(value, layout);
      for (let size = 0; size < text.length - 1; size++) {
        expect(() => decodeJsonl(text.slice(0, size), layout)).toThrow();
      }
      expect(sameJsonDocument(decodeJsonl(text.slice(0, -1), layout), value)).toBe(true);
    }), { numRuns: 60 });
  });

  it("recusa linha removida, repetida ou acrescentada em qualquer posição", () => {
    fc.assert(fc.property(doc, (value) => {
      const lines = encodeJsonl(value, layout).slice(0, -1).split("\n");
      lines.forEach((line, i) => {
        expect(() => decodeJsonl(lines.toSpliced(i, 1).join("\n"), layout)).toThrow();
        expect(() => decodeJsonl(lines.toSpliced(i, 0, line).join("\n"), layout)).toThrow();
      });
    }), { numRuns: 500 });
  });
});

it("aceita quebras CRLF, comuns em cassettes versionados no Windows", () => {
  const value = { list: [1, "a\r\nb"], map: { a: 1 } };
  expect(decodeJsonl(encodeJsonl(value, layout).replaceAll("\n", "\r\n"), layout)).toEqual(value);
});

it("recusa envelopes fora do contrato sem expor o conteúdo", () => {
  const head = '{"type":"doc","format":1,"data":{"list":[],"map":{}}}';
  const bad = [
    `${head}\n{"type":"list","data":SEGREDO}\n{"type":"end","lines":2}`,
    `${head}\n{"type":"outro","data":1}\n{"type":"end","lines":2}`,
    `${head}\n{"type":"list"}\n{"type":"end","lines":2}`,
    `${head}\n{"type":"list","key":"a","data":1}\n{"type":"end","lines":2}`,
    `${head}\n{"type":"map","data":1}\n{"type":"end","lines":2}`,
    `${head}\n{"type":"map","key":"a","data":1}\n{"type":"map","key":"a","data":2}\n{"type":"end","lines":3}`,
    `${head}\n[1]\n{"type":"end","lines":2}`,
    `${head.replace('"format":1', '"format":2')}\n{"type":"end","lines":1}`,
    `${head.replace('"doc"', '"index"')}\n{"type":"end","lines":1}`,
    `${head}\n\n{"type":"end","lines":2}`,
    `${head.replace("[]", '["SEGREDO"]')}\n{"type":"end","lines":1}`,
    `${head.replace('"map":{}', '"map":{"a":"SEGREDO"}')}\n{"type":"end","lines":1}`,
    `${head.replace('"map":{}', '"map":{"a":1}')}\n{"type":"map","key":"b","data":2}\n{"type":"end","lines":2}`,
    "", "null", "{}",
  ];
  for (const text of bad) {
    let message = "";
    try { decodeJsonl(text, layout); } catch (error) { message = (error as Error).message; }
    expect(message, text).toMatch(/^JSON Lines /);
    expect(message).not.toContain("SEGREDO");
  }
});

it("distingue o formato atual de documentos JSON legados", () => {
  for (const value of [{ version: 1, sessions: [] }, { type: "session" }, null, [1]]) {
    expect(isJsonl(JSON.stringify(value), SESSION_JSONL)).toBe(false);
    expect(isJsonl(JSON.stringify(value, null, 2), SESSION_JSONL)).toBe(false);
  }
});
