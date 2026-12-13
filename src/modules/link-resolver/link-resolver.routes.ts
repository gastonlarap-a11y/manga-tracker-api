import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { defaultHook, errorSchema } from "../../lib/http";
import {
  AGENT_NAMES,
  AGENT_TIMEOUT_MS,
  EFFORTS,
  findAgents,
  getResolverSettings,
  MODEL_PATTERN,
  preferredAgent,
  ResolverError,
  resolveLink,
  SCOPES,
  saveResolverSettings,
} from "./link-resolver.service";

export const agentsSchema = z
  .object({
    agents: z.array(z.object({ name: z.enum(AGENT_NAMES) })),
    // The agent the settings start a search with, when it is installed;
    // null leaves the first one.
    preferred: z.enum(AGENT_NAMES).nullable(),
  })
  .openapi("LinkResolverAgents");

const agentTuningSchema = z
  .object({
    // Null: the agent's own configuration decides.
    model: z.string().regex(MODEL_PATTERN).nullable(),
    effort: z.enum(EFFORTS).nullable(),
  })
  .openapi("AgentTuning");

export const resolverSettingsSchema = z
  .object({
    agent: z.enum(AGENT_NAMES).nullable(),
    claude: agentTuningSchema,
    codex: agentTuningSchema,
  })
  .openapi("LinkResolverSettings");

const getSettingsRoute = createRoute({
  method: "get",
  path: "/link-resolver/settings",
  tags: ["link-resolver"],
  responses: {
    200: {
      description:
        "Which agent a search starts with, and each agent's model and effort. Local to this machine",
      content: { "application/json": { schema: resolverSettingsSchema } },
    },
  },
});

const putSettingsRoute = createRoute({
  method: "put",
  path: "/link-resolver/settings",
  tags: ["link-resolver"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: resolverSettingsSchema } },
    },
  },
  responses: {
    200: {
      description: "The settings, saved",
      content: { "application/json": { schema: resolverSettingsSchema } },
    },
  },
});

export const resolveOutcomeSchema = z
  .discriminatedUnion("status", [
    z.object({
      status: z.literal("found"),
      url: z.string(),
      chapterLabel: z.string().nullable(),
      note: z.string(),
      checks: z.object({
        // blocked: the site refuses servers, so the page could not be read.
        reachable: z.enum(["ok", "blocked"]),
        series: z.boolean(),
        chapter: z.boolean(),
      }),
    }),
    z.object({ status: z.literal("not-found"), note: z.string() }),
    // The agent proposed a page that does not open: shown, never offered.
    z.object({
      status: z.literal("rejected"),
      url: z.string(),
      reason: z.string(),
      note: z.string(),
    }),
  ])
  .openapi("ResolveLinkOutcome");

const agentsRoute = createRoute({
  method: "get",
  path: "/link-resolver/agents",
  tags: ["link-resolver"],
  responses: {
    200: {
      description:
        "The AI agents installed on this machine that can look a chapter up",
      content: { "application/json": { schema: agentsSchema } },
    },
  },
});

const resolveRoute = createRoute({
  method: "post",
  path: "/mangas/{id}/resolve-link",
  tags: ["link-resolver"],
  request: {
    params: z.object({ id: z.string() }),
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z
            .object({
              agent: z.enum(AGENT_NAMES),
              // same-site: the site's current address for the chapter.
              // any-site: the same chapter on another site.
              scope: z.enum(SCOPES),
            })
            .openapi("ResolveLinkBody"),
        },
      },
    },
  },
  responses: {
    200: {
      description:
        "What the agent found, checked against the page. Nothing is stored",
      content: { "application/json": { schema: resolveOutcomeSchema } },
    },
    404: {
      description: "No such manga, never read, or the agent is not installed",
      content: { "application/json": { schema: errorSchema } },
    },
    409: {
      description: "Another search is running",
      content: { "application/json": { schema: errorSchema } },
    },
    502: {
      description: "The agent failed or answered nothing usable",
      content: { "application/json": { schema: errorSchema } },
    },
    504: {
      description: "The agent searched for its whole time without an answer",
      content: { "application/json": { schema: errorSchema } },
    },
  },
});

/** The Bun server, as Hono receives it in `c.env` when Bun serves the app. */
interface IdleTimeoutSetter {
  timeout: (request: Request, seconds: number) => void;
}

function isIdleTimeoutSetter(env: unknown): env is IdleTimeoutSetter {
  return (
    typeof env === "object" &&
    env !== null &&
    "timeout" in env &&
    typeof env.timeout === "function"
  );
}

export const linkResolverRoutes = new OpenAPIHono({ defaultHook })
  .openapi(agentsRoute, async (c) => {
    const [agents, settings] = await Promise.all([
      findAgents(),
      getResolverSettings(),
    ]);
    return c.json(
      {
        agents: agents.map((agent) => ({ name: agent.name })),
        preferred: preferredAgent(agents, settings),
      },
      200,
    );
  })
  .openapi(getSettingsRoute, async (c) =>
    c.json(await getResolverSettings(), 200),
  )
  .openapi(putSettingsRoute, async (c) =>
    c.json(await saveResolverSettings(c.req.valid("json")), 200),
  )
  .openapi(resolveRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { agent, scope } = c.req.valid("json");
    // The server closes a connection idle for 120 s (src/index.ts); a search
    // may take longer, so this one request waits past the agent's own limit.
    // Absent under app.request in tests, where nothing times out.
    if (isIdleTimeoutSetter(c.env)) {
      c.env.timeout(c.req.raw, AGENT_TIMEOUT_MS / 1000 + 30);
    }
    try {
      return c.json(await resolveLink(id, agent, scope), 200);
    } catch (error) {
      if (!(error instanceof ResolverError)) {
        throw error;
      }
      // Expected failures mapped to documented answers; anything else is a bug.
      if (error.kind === "busy") {
        return c.json({ error: error.message }, 409);
      }
      if (error.kind === "failed") {
        return c.json({ error: error.message }, 502);
      }
      if (error.kind === "timeout") {
        return c.json({ error: error.message }, 504);
      }
      return c.json({ error: error.message }, 404);
    }
  });
