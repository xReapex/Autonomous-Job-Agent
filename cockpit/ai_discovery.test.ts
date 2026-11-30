import { test, expect } from "bun:test";
import { autonomousBlockReason } from "./autonomous_guard";

test("an LLM job whose main stack is absent from the CV is blocked", () => {
  expect(autonomousBlockReason({title: "Développeur Python LLM", minutes: 30})).toBe("stack principale absente du CV");
});
