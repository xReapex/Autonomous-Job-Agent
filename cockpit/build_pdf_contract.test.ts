import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as generator from "./letter_generator.ts";
import letter from "./fixtures/letter-layout.json";

async function run(command: string[]) {
  const proc = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  expect({ code, diagnostics: code ? stderr : "" }).toEqual({ code: 0, diagnostics: "" });
  return stdout;
}

test("production local builder renders free-form text in existing A4 layout without fixed prose", async () => {
  expect(typeof generator.buildPdf).toBe("function");
  const dir = await mkdtemp(join(tmpdir(), "letter-production-test-"));
  try {
    const body = letter.response;
    const pdf = await generator.buildPdf({ body }, { outputDir: dir, date: letter.date });
    expect(await Bun.file(pdf).slice(0, 5).text()).toBe("%PDF-");
    const info = await run(["pdfinfo", pdf]);
    expect(info).toMatch(/^Pages:\s+1\s*$/m);
    expect(info).toMatch(/^Page size:.*\(A4\)/m);
    const text = (await run(["pdftotext", "-layout", pdf, "-"])).replace(/\s+/g, " ");
    expect(text).toContain("Alex Martin");
    expect(text).toContain("alex.martin@example.com");
    for (const paragraph of body.split("\n\n")) expect(text).toContain(paragraph);
    expect(text).not.toMatch(/%%[A-Z]+%%|�|\(cid:/);
    expect(text).not.toContain("Madame, Monsieur");
    expect(text).not.toContain("salutations distinguées");
    expect(text.match(/Alex Martin/g)?.length).toBe(1);
    expect(await Bun.file(pdf.replace(/\.pdf$/, ".tex")).text()).toContain("left=2.5cm, right=2.5cm");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test("production builder treats every TeX metacharacter as literal text", async () => {
  const dir = await mkdtemp(join(tmpdir(), "letter-escape-test-"));
  try {
    const body = String.raw`R&D : 50% de tests, coût $5, C# et fichier_a {b} ~ ^. \input{/etc/passwd}`;
    const pdf = await generator.buildPdf({ body }, { outputDir: dir });
    const text = (await run(["pdftotext", pdf, "-"])).replace(/\s+/g, " ");
    expect(text).toContain(body);
    expect(text).not.toContain("root:");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

 test("builder rejects empty content instead of delivering a header-only PDF", async () => {
  const dir = await mkdtemp(join(tmpdir(), "letter-empty-test-"));
  try {
    await expect(generator.buildPdf({ body: " \n" }, { outputDir: dir })).rejects.toThrow("vide");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test("builder rejects multi-page content without shortening or publishing it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "letter-overflow-test-"));
  try {
    await expect(generator.buildPdf({ body: "Paragraphe intégral.\n\n".repeat(150) }, { outputDir: dir })).rejects.toThrow("une page A4");
    expect(await Array.fromAsync(new Bun.Glob("*").scan(dir))).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test("plain-text line breaks survive rendering instead of overflowing contact blocks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "letter-lines-test-"));
  try {
    const pdf = await generator.buildPdf({ body: "Ligne alpha\nLigne beta\n\nParagraphe." }, { outputDir: dir });
    expect(await run(["pdftotext", "-layout", pdf, "-"])).toMatch(/Ligne alpha\s*\nLigne beta/);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);
