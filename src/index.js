import Koa from "koa";
import Router from "@koa/router";
import { getArtistWorks } from "./bili.js";

const app = new Koa();
const router = new Router();

router.get("/", async (ctx) => {
  ctx.body = {
    status: true,
    message: "deployed successfully",
  };
});

router.get("/bili/:id", async (ctx) => {
  const uid = String(ctx.params.id || "").trim();
  if (!/^\d+$/.test(uid)) {
    ctx.status = 400;
    ctx.body = { error: "Invalid uid" };
    return;
  }

  const pn = Number(ctx.query.pn || ctx.query.page || 1);
  const ps = Number(ctx.query.ps || 30);
  const bypassCache = ctx.query.refresh === "1" || ctx.query.refresh === "true";

  try {
    const result = await getArtistWorks({ id: uid }, pn, "main", {
      ps,
      bypassCache,
    });
    ctx.body = result;
  } catch (error) {
    console.error(`[biliapi] uid=${uid} failed:`, error?.message || error);
    ctx.status = 502;
    ctx.body = {
      error: "Failed to fetch bilibili videos",
      code: error?.biliCode ?? null,
      message: error?.message || "Internal Server Error",
    };
  }
});

app.use(router.routes());
app.use(router.allowedMethods());

if (!process.env.VERCEL) {
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => {
    console.log(`biliapi listening on port ${port}`);
  });
}

export default app.callback();
