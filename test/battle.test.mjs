import { battle, MODELS } from "../relay.js";
let down = "";
const seen = [];
globalThis.fetch = async (u, o) => {
  const b = JSON.parse(o.body), last = b.messages.at(-1).content;
  if (b.model === down) return new Response("", { status: 500 });
  const kind = last.startsWith("Other models") ? "challenge" : last.startsWith("Question:") ? "judge" : "open";
  seen.push(`${kind} ${b.model}${kind === "challenge" ? " saw rival: " + /ANSWER-/.test(last) : ""}`);
  return Response.json({ choices: [{ message: { content: kind === "open" ? "ANSWER-" + b.model : "flaw found FINAL: better" } }] });
};
const go = () => battle({}, MODELS.slice(0, 2), [{ role: "user", content: "q" }], "low");
let r = await go();
console.log(seen.join("\n"), "\nbattled", r.battled, "calls", r.calls);
down = MODELS[1].model;
r = await go();
console.log("one model down -> battled", r.battled);
