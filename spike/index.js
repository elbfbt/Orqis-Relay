// Phase 0: how much CPU does a Durable Object get on Workers Free?
import { DurableObject } from "cloudflare:workers";

// Workers freeze the clock while code runs, so we burn loop counts, not milliseconds.
function burn(millions) {
  let x = 0;
  for (let i = 0; i < millions * 1e6; i++) x += Math.sqrt(i);
  return x;
}

export class Spike extends DurableObject {
  run(n) {
    return burn(n);
  }
  async arm(n) {
    await this.ctx.storage.put({ n, result: "FAILED (did not finish)" });
    await this.ctx.storage.setAlarm(Date.now() + 500);
  }
  async alarm(info) {
    if (info?.retryCount) return; // never burn again on a retry
    const x = burn(await this.ctx.storage.get("n"));
    if (x > 0) await this.ctx.storage.put("result", "ok");
  }
  result() {
    return this.ctx.storage.get("result");
  }
}

const fresh = (env) => env.SPIKE.get(env.SPIKE.newUniqueId());

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/") return new Response(null, { status: 404 });
    const lines = ["Durable Object CPU test (n = million loop iterations)"];
    for (const n of [1, 5, 20, 80, 320]) {
      let direct = "ok";
      let alarm;
      try {
        await fresh(env).run(n);
      } catch (e) {
        direct = "FAILED: " + e.message;
      }
      try {
        const stub = fresh(env);
        await stub.arm(n);
        await scheduler.wait(n > 80 ? 8000 : 4000);
        alarm = await stub.result();
      } catch (e) {
        alarm = "FAILED: " + e.message;
      }
      lines.push(`n=${n}: request ${direct} | alarm ${alarm}`);
    }
    return new Response(lines.join("\n"));
  },
};
