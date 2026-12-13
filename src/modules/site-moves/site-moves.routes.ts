import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { defaultHook, errorSchema } from "../../lib/http";
import {
  decideSiteMove,
  getSiteMoves,
  type SiteMoveDecision,
  undoSiteMove,
} from "./site-moves.service";

// A bare hostname: what a site moves between. Not a URL — a path would mean
// something no move can promise.
const hostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/, {
    message: "Expected a hostname such as example.com",
  });

const decisionSchema = z
  .object({
    fromHost: z.string(),
    // Null: the person said this host did not move.
    toHost: z.string().nullable(),
    decidedAt: z.iso.datetime(),
  })
  .openapi("SiteMoveDecision");

export const siteMovesSchema = z
  .object({
    // Every site read on, the most recently read first.
    sites: z.array(
      z.object({
        host: z.string(),
        series: z.number().int(),
        lastReadAt: z.iso.datetime(),
        movedTo: z.string().nullable(),
      }),
    ),
    decisions: z.array(decisionSchema),
    // Hosts nothing was read on since another one took their series over.
    // Never applied until the person confirms one.
    suggestions: z.array(
      z.object({
        fromHost: z.string(),
        toHost: z.string(),
        series: z.number().int(),
      }),
    ),
  })
  .openapi("SiteMoves");

function toDecisionDto(decision: SiteMoveDecision) {
  return { ...decision, decidedAt: decision.decidedAt.toISOString() };
}

const fromHostParams = z.object({ fromHost: hostSchema });

const listRoute = createRoute({
  method: "get",
  path: "/site-moves",
  tags: ["site-moves"],
  responses: {
    200: {
      description:
        "The sites read on, the moves decided and the ones that look like moves",
      content: { "application/json": { schema: siteMovesSchema } },
    },
  },
});

const decideRoute = createRoute({
  method: "put",
  path: "/site-moves/{fromHost}",
  tags: ["site-moves"],
  request: {
    params: fromHostParams,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z
            .object({ toHost: hostSchema.nullable() })
            .openapi("DecideSiteMoveBody"),
        },
      },
    },
  },
  responses: {
    200: {
      description:
        "Recorded: links read on fromHost are served on toHost from now on (null: it did not move). Local to this machine",
      content: { "application/json": { schema: decisionSchema } },
    },
    400: {
      description: "Invalid host, or a host moving to itself",
      content: { "application/json": { schema: errorSchema } },
    },
  },
});

const undoRoute = createRoute({
  method: "delete",
  path: "/site-moves/{fromHost}",
  tags: ["site-moves"],
  request: { params: fromHostParams },
  responses: {
    204: { description: "Decision taken back; links are served as read" },
    404: {
      description: "Nothing was decided about this host",
      content: { "application/json": { schema: errorSchema } },
    },
  },
});

export const siteMovesRoutes = new OpenAPIHono({ defaultHook })
  .openapi(listRoute, async (c) => {
    const overview = await getSiteMoves();
    return c.json(
      {
        sites: overview.sites.map((site) => ({
          ...site,
          lastReadAt: site.lastReadAt.toISOString(),
        })),
        decisions: overview.decisions.map(toDecisionDto),
        suggestions: overview.suggestions,
      },
      200,
    );
  })
  .openapi(decideRoute, async (c) => {
    const { fromHost } = c.req.valid("param");
    const { toHost } = c.req.valid("json");
    if (toHost === fromHost) {
      return c.json({ error: "A site cannot move to itself" }, 400);
    }
    return c.json(toDecisionDto(await decideSiteMove(fromHost, toHost)), 200);
  })
  .openapi(undoRoute, async (c) => {
    const { fromHost } = c.req.valid("param");
    if (!(await undoSiteMove(fromHost))) {
      return c.json({ error: "No decision about this host" }, 404);
    }
    return c.body(null, 204);
  });
