import { describe, expect, test } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.js";

describe("BUILTIN_SLASH_COMMANDS", () => {
	test("includes restart command", () => {
		expect(BUILTIN_SLASH_COMMANDS.some((command) => command.name === "restart")).toBe(true);
	});
});
