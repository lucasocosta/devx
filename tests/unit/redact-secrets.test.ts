import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { redactSecrets, redactSecretsInPayload } from "../../src/core/redact.js";

describe("redactSecrets", () => {
  it.each([
    ...["ghp_", "gho_", "ghu_", "ghs_", "github_pat_"].map(prefix => prefix + "aB39".repeat(12)),
    "sk-" + "abcd".repeat(8), "sk-ant-api03-" + "Ab39_".repeat(8),
    "AKIA1234567890ABCDEF",
    "-----BEGIN PRIVATE KEY-----\nabc123\ndef456\n-----END PRIVATE KEY-----",
    "-----BEGIN RSA PRIVATE KEY-----\r\nabc123\r\n-----END RSA PRIVATE KEY-----",
  ])("mascara credencial inequívoca: %s", secret => {
    expect(redactSecrets(`Antes ${secret} depois`)).toBe("Antes [REDACTED] depois");
  });

  it("preserva cabeçalho, esquema Bearer e URL legíveis", () => {
    expect(redactSecrets("Authorization: Bearer curto")).toBe("Authorization: Bearer [REDACTED]");
    expect(redactSecrets("bearer eyJhbGciOiJIUzI1NiJ9.abc123.signature"))
      .toBe("bearer [REDACTED]");
    expect(redactSecrets("acesse https://lucas:p%40ssword@host:8443/path?q=ok"))
      .toBe("acesse https://lucas:[REDACTED]@host:8443/path?q=ok");
  });

  it.each([
    "5e50ed0 9ac9439", "a".repeat(40), "b".repeat(64),
    "862424ba-a24b-4df8-862d-568f98a2fd2a", "run-a7cdc651", "sessao-normal-1234",
    "/home/lucas/projects/devx/src/core/session-store.ts", "C:\\Users\\Lucas\\projeto",
    "Texto comum em português, sk-curta, ghp_exemplo e Bearer exemplo.",
    "https://example.com/path", "https://lucas@host/path",
  ])("não altera identificadores, caminhos ou texto comum: %s", text => {
    expect(redactSecrets(text)).toBe(text);
  });

  it("percorre respostas de elicitation, erros, steering e eventos sem mutar o original", () => {
    const secret = "ghp_" + "a".repeat(36);
    const original = { userInputs: [{ answer: secret, fields: { token: secret, ok: true } }],
      interventions: [{ message: `use ${secret}` }], timeline: [{ error: secret }], count: 2 };
    const result = redactSecretsInPayload(original);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.userInputs[0]?.fields).toEqual({ token: "[REDACTED]", ok: true });
    expect(result.count).toBe(2);
    expect(original.userInputs[0]?.answer).toBe(secret);
  });
});

it("mascara tokens com hífen final, Bearer curto e senhas com @ sem confundir consultas", () => {
  const token = "sk-proj-" + "xy_9".repeat(10) + "-";
  expect(redactSecrets(token)).toBe("[REDACTED]");
  expect(redactSecrets("Bearer a1b2")).toBe("Bearer [REDACTED]");
  expect(redactSecrets("https://:p@ss@example.com/a")).toBe("https://:[REDACTED]@example.com/a");
  for (const value of ["https://host:8443?email=a@b.com", "https://github.com/lucasocosta/devx",
    "VERDICT: pass\nSTATUS: PASS\nCHK001\nWAIVER: CHK001 | ok"]) {
    expect(redactSecrets(value)).toBe(value);
  }
});

it("trata entradas extensas e vários inícios de PEM sem fechamento", () => {
  const text = "a".repeat(100_000);
  expect(redactSecrets(text)).toBe(text);
  expect(redactSecrets("-----BEGIN PRIVATE KEY-----\n".repeat(5000) + text)).toBe("[REDACTED]");
  expect(redactSecrets("sk-".repeat(40000))).toBe("[REDACTED]");
});

it("mascara a senha de URLs com qualquer esquema, inclusive sem usuário e em listas", () => {
  for (const [text, expected] of [
    ["DATABASE_URL=postgres://app:s3nh4Forte@db.local:5432/x", "DATABASE_URL=postgres://app:[REDACTED]@db.local:5432/x"],
    ["redis://:s3nh4@h:6379", "redis://:[REDACTED]@h:6379"],
    ["ssh://git:pw12345@h/r", "ssh://git:[REDACTED]@h/r"],
    ["jdbc:postgresql://u:p@h", "jdbc:postgresql://u:[REDACTED]@h"],
    ["mongodb+srv://u:p@h1:27017,h2:27017/db", "mongodb+srv://u:[REDACTED]@h1:27017,h2:27017/db"],
    ["amqp://u:p1@h1,amqps://u:p2@h2", "amqp://u:[REDACTED]@h1,amqps://u:[REDACTED]@h2"],
  ] as const) expect(redactSecrets(text)).toBe(expected);
  for (const text of ["ssh://git@github.com:22/a/b", "s3://bucket/chave", "redis://localhost:6379/0", "http://[::1]:80/a@b",
    "file:///c:/a@b", "std::vec e a@b.com"]) {
    expect(redactSecrets(text)).toBe(text);
  }
});

it("poupa prosa depois de Bearer, em português e inglês, e mascara o restante", () => {
  for (const text of [
    "Implementar autenticação com Bearer token na API", "Bearer authentication flow", "use Bearer tokens, please",
    "Suporte a Bearer autenticação", "o esquema Bearer é aceito", "Bearer e Basic", "Bearer não informado.", "BEARER TOKEN",
    "Bearer token.\nDepois", "(Bearer token)", "Bearer inválido", "Bearer is required",
  ]) expect(redactSecrets(text)).toBe(text);
  for (const [text, expected] of [
    ["Bearer segredo", "Bearer [REDACTED]"], ["Bearer tokenabc", "Bearer [REDACTED]"], ["Bearer token-a1b2", "Bearer [REDACTED]"],
    ["Bearer token.a1b2", "Bearer [REDACTED]"], ["Bearer token1", "Bearer [REDACTED]"], ["Bearer auth=", "Bearer [REDACTED]"],
    ["Authorization: Bearer token", "Authorization: Bearer [REDACTED]"],
    ["authorization:bearer exemplo.", "authorization:bearer [REDACTED]"],
    ['{"Authorization": "Bearer token"}', '{"Authorization": "Bearer [REDACTED]"}'],
    ["Authorization=Bearer com", "Authorization=Bearer [REDACTED]"],
  ] as const) expect(redactSecrets(text)).toBe(expected);
});

it("é idempotente", () => {
  const piece = fc.constantFrom("Bearer ", "Authorization: ", "token", "tokens", ".", "-", ":", "://", "@", "/", "=", " ", "\n", "é",
    "https", "redis", "u", "a1b2", "sk-", "x".repeat(24), "ghp_", "AKIA1234567890ABCDEF", "[REDACTED]", '"', ",",
    "-----BEGIN PRIVATE KEY-----", "-----END PRIVATE KEY-----");
  fc.assert(fc.property(fc.oneof(fc.string(), fc.array(piece, { maxLength: 14 }).map((parts) => parts.join(""))), (text) => {
    const once = redactSecrets(text);
    expect(redactSecrets(once)).toBe(once);
  }), { numRuns: 3000 });
});

it("não degrada com entradas repetitivas", () => {
  for (const text of ["a.", "://", "://a:", "Bearer ", "Authorization: ", ":"]) {
    const started = performance.now();
    redactSecrets(text.repeat(100_000));
    redactSecrets(`x://${text.trim().repeat(100_000)}`);
    expect(performance.now() - started, text).toBeLessThan(2_000);
  }
});
