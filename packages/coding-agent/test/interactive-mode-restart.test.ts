import * as childProcess from "child_process";
import { afterEach, describe, expect, test, vi } from "vitest";
import { isBunBinary } from "../src/config.js";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.js";

type ProcessExecve = (file: string, args: string[], env: NodeJS.ProcessEnv) => never;
type ProcessWithExecve = NodeJS.Process & { execve?: ProcessExecve };

type BuildRestartArgvMethod = (this: object, restartArgs: string[]) => string[];
type RestartMethod = (this: { gracefulStop: () => Promise<boolean> }, argv: string[]) => Promise<void>;
type HandleRestartCommandMethod = (
	this: {
		session: { isStreaming: boolean; isCompacting: boolean };
		showWarning: (message: string) => void;
		buildRestartArgv: (restartArgs: string[]) => string[];
		restart: (argv: string[]) => Promise<void>;
	},
	text: string,
) => Promise<void>;

function getPrototypeMethod<T>(name: string): T {
	const method = (InteractiveMode.prototype as unknown as Record<string, unknown>)[name];
	if (typeof method !== "function") {
		throw new Error(`Expected InteractiveMode.${name} to be a function`);
	}
	return method as T;
}

describe("InteractiveMode restart", () => {
	const originalArgv = [...process.argv];
	const processWithExecve = process as ProcessWithExecve;
	const originalExecve = processWithExecve.execve;

	afterEach(() => {
		vi.restoreAllMocks();
		process.argv = [...originalArgv];
		processWithExecve.execve = originalExecve;
	});

	test("buildRestartArgv returns process argv when no new args are supplied", () => {
		const buildRestartArgv = getPrototypeMethod<BuildRestartArgvMethod>("buildRestartArgv");
		process.argv = ["/usr/local/bin/node", "/tmp/pi/dist/cli.js", "--model", "gpt-5.4"];

		const result = buildRestartArgv.call({}, []);

		expect(result).toEqual(process.argv);
	});

	test("buildRestartArgv creates clean slate argv with runtime prefix when args are supplied", () => {
		const buildRestartArgv = getPrototypeMethod<BuildRestartArgvMethod>("buildRestartArgv");
		process.argv = ["/usr/local/bin/node", "/tmp/pi/dist/cli.js", "--model", "old-model"];

		const result = buildRestartArgv.call({}, ["--model", "new-model", "--offline"]);
		const prefixLength = isBunBinary ? 1 : 2;

		expect(result).toEqual([...process.argv.slice(0, prefixLength), "--model", "new-model", "--offline"]);
	});

	test("handleRestartCommand parses quoted args and forwards clean argv to restart", async () => {
		const handleRestartCommand = getPrototypeMethod<HandleRestartCommandMethod>("handleRestartCommand");
		const buildRestartArgv = vi
			.fn<(restartArgs: string[]) => string[]>()
			.mockImplementation((restartArgs) => ["node", "cli.js", ...restartArgs]);
		const restart = vi.fn<(argv: string[]) => Promise<void>>().mockResolvedValue(undefined);
		const showWarning = vi.fn<(message: string) => void>();

		await handleRestartCommand.call(
			{
				session: { isStreaming: false, isCompacting: false },
				showWarning,
				buildRestartArgv,
				restart,
			},
			'/restart --model "gpt-5.4" --offline',
		);

		expect(showWarning).not.toHaveBeenCalled();
		expect(buildRestartArgv).toHaveBeenCalledWith(["--model", "gpt-5.4", "--offline"]);
		expect(restart).toHaveBeenCalledWith(["node", "cli.js", "--model", "gpt-5.4", "--offline"]);
	});

	test("handleRestartCommand warns and exits when streaming is active", async () => {
		const handleRestartCommand = getPrototypeMethod<HandleRestartCommandMethod>("handleRestartCommand");
		const buildRestartArgv = vi.fn<(restartArgs: string[]) => string[]>();
		const restart = vi.fn<(argv: string[]) => Promise<void>>().mockResolvedValue(undefined);
		const showWarning = vi.fn<(message: string) => void>();

		await handleRestartCommand.call(
			{
				session: { isStreaming: true, isCompacting: false },
				showWarning,
				buildRestartArgv,
				restart,
			},
			"/restart",
		);

		expect(showWarning).toHaveBeenCalledWith("Wait for the current response to finish before restarting.");
		expect(buildRestartArgv).not.toHaveBeenCalled();
		expect(restart).not.toHaveBeenCalled();
	});

	test("handleRestartCommand warns and exits when compaction is active", async () => {
		const handleRestartCommand = getPrototypeMethod<HandleRestartCommandMethod>("handleRestartCommand");
		const buildRestartArgv = vi.fn<(restartArgs: string[]) => string[]>();
		const restart = vi.fn<(argv: string[]) => Promise<void>>().mockResolvedValue(undefined);
		const showWarning = vi.fn<(message: string) => void>();

		await handleRestartCommand.call(
			{
				session: { isStreaming: false, isCompacting: true },
				showWarning,
				buildRestartArgv,
				restart,
			},
			"/restart",
		);

		expect(showWarning).toHaveBeenCalledWith("Wait for compaction to finish before restarting.");
		expect(buildRestartArgv).not.toHaveBeenCalled();
		expect(restart).not.toHaveBeenCalled();
	});

	test("restart returns early when gracefulStop reports no-op", async () => {
		const restart = getPrototypeMethod<RestartMethod>("restart");
		const gracefulStop = vi.fn<() => Promise<boolean>>().mockResolvedValue(false);
		const spawnSyncSpy = vi.spyOn(childProcess, "spawnSync");
		const exitSpy = vi.spyOn(process, "exit");

		await restart.call({ gracefulStop }, ["node", "cli.js", "--offline"]);

		expect(spawnSyncSpy).not.toHaveBeenCalled();
		expect(exitSpy).not.toHaveBeenCalled();
	});

	test("restart uses execve path when available", async () => {
		const restart = getPrototypeMethod<RestartMethod>("restart");
		const gracefulStop = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
		const sentinel = new Error("execve called");
		const spawnSyncSpy = vi.spyOn(childProcess, "spawnSync");
		const exitSpy = vi.spyOn(process, "exit");
		processWithExecve.execve = vi.fn<ProcessExecve>().mockImplementation(() => {
			throw sentinel;
		});

		await expect(restart.call({ gracefulStop }, ["node", "cli.js", "--offline"])).rejects.toBe(sentinel);
		expect(spawnSyncSpy).not.toHaveBeenCalled();
		expect(exitSpy).not.toHaveBeenCalled();
	});

	test("restart falls back to spawnSync and mirrors exit code when execve is unavailable", async () => {
		const restart = getPrototypeMethod<RestartMethod>("restart");
		const gracefulStop = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
		processWithExecve.execve = undefined;
		const spawnSyncSpy = vi.spyOn(childProcess, "spawnSync").mockReturnValue({
			status: 7,
			output: [],
			pid: 123,
			signal: null,
			stdout: "",
			stderr: "",
			error: undefined,
		} as unknown as ReturnType<typeof childProcess.spawnSync>);
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
			throw new Error(`exit:${code ?? "undefined"}`);
		});

		await expect(restart.call({ gracefulStop }, ["node", "cli.js", "--offline"])).rejects.toThrow("exit:7");
		expect(spawnSyncSpy).toHaveBeenCalledWith(process.execPath, ["cli.js", "--offline"], {
			env: process.env,
			stdio: "inherit",
		});
		expect(exitSpy).toHaveBeenCalledWith(7);
	});
});
