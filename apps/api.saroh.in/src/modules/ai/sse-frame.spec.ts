import { sseFrame } from "./ask-ai.service";

describe("sseFrame", () => {
    it("carries no raw <, > or &, and reads back the same", () => {
        const event = {
            type: "text",
            text: 'a <script>alert("x")</script> & b\u2028c',
        } as unknown as Parameters<typeof sseFrame>[0];
        const frame = sseFrame(event);
        const data = frame.split("\n")[1]!.slice("data: ".length);
        expect(data).not.toMatch(/[<>&\u2028\u2029]/);
        expect(JSON.parse(data)).toEqual(event);
        expect(frame.endsWith("\n\n")).toBe(true);
    });
});
