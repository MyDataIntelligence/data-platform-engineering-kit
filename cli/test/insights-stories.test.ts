import { describe, expect, it } from "vitest";
import type { Digest } from "../src/lib/insights.js";
import { costPerStory, storyCostLine, storyOf } from "../src/lib/insightsStories.js";

const step = (at: number, cost: number) => ({ at, ms: 1000, cost, context: 10_000, model: "github-copilot/gpt-6.3-astra" });
const chat = (o: Partial<Digest> & { id: string }): Digest => ({ v: 1, title: "chat", folder: "/work/repo", created: 0, updated: 0, steps: [], tools: [], users: [], compactions: [], names: [], wakes: [], places: [], rounds: [], ...o }) as Digest;
const tool = (command: string) => ({ at: 1, ms: 1, kind: "work", label: "bash", command, failed: false }) as Digest["tools"][number];

describe("dpek insights: what each story cost", () => {
  it("a conversation belongs to the story its commands, branch or folder name; else its title; else none", () => {
    expect(storyOf(chat({ id: "a", tools: [tool("dpek story show --id 123"), tool("dpek commit --push"), tool("git switch feature/123-load")] }))).toBe("123");
    expect(storyOf(chat({ id: "b", places: [{ dir: "C:\\work\\sets\\feature-456-export", periods: [] }] as Digest["places"] }))).toBe("456");
    expect(storyOf(chat({ id: "c", title: "Fix voor #789" }))).toBe("789");
    expect(storyOf(chat({ id: "d", title: "README bijwerken" }))).toBeUndefined();
  });

  it("cost and steps per story in the period, a subagent counted with its parent's story, the most expensive first", () => {
    const rows = costPerStory(
      [
        chat({ id: "p", tools: [tool("dpek prompt render story-run --id 123")], steps: [step(10, 1.5), step(20, 0.5), step(999, 9)] }),
        chat({ id: "s", parent: "p", steps: [step(15, 1)] }),
        chat({ id: "q", title: "#456", steps: [step(12, 0.25)] }),
        chat({ id: "r", title: "losse vraag", steps: [step(13, 0.1)] }),
      ],
      0,
      100,
    );
    expect(rows).toEqual([
      { story: "123", chats: 1, steps: 3, cost: 3 },
      { story: "456", chats: 1, steps: 1, cost: 0.25 },
      { story: "-", chats: 1, steps: 1, cost: 0.1 },
    ]);
    expect(storyCostLine(rows, true)).toBe("kosten per story: #123 $3.00 (1 chat, 3 stappen), #456 $0.25 (1 chat, 1 stappen), zonder story $0.10");
    expect(storyCostLine([{ story: "1", chats: 1, steps: 2, cost: 0 }], true)).toBeUndefined();
  });
});
