import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { GraphClient } from "../graph-client.js";

function toolResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], isError };
}

export function registerAzureTools(
  server: McpServer,
  graphClient: GraphClient,
) {
  // ── List Devices ────────────────────────────────────────────────────
  server.tool(
    "list_devices",
    "List devices registered or joined in Azure AD / Entra ID with OS and compliance status.",
    {
      filter: z
        .string()
        .optional()
        .describe("Filter by device display name (partial match)"),
      os: z
        .string()
        .optional()
        .describe(
          "Filter by operating system (e.g. 'Windows', 'iOS', 'Android', 'macOS')",
        ),
      trust_type: z
        .string()
        .optional()
        .describe(
          "Filter by trust type: AzureAD (Azure AD Joined), ServerAD (Hybrid Azure AD Joined), Workplace (Registered)",
        ),
      enabled_only: z
        .boolean()
        .optional()
        .default(false)
        .describe("Return only enabled/active devices"),
      max_results: z
        .number()
        .optional()
        .default(50)
        .describe("Maximum number of results to return (default: 50)"),
    },
    async ({ filter, os, trust_type, enabled_only, max_results }) => {
      try {
        const parts: string[] = [];
        if (filter) parts.push(`startsWith(displayName,'${filter}')`);
        if (os) parts.push(`operatingSystem eq '${os}'`);
        if (trust_type) parts.push(`trustType eq '${trust_type}'`);
        if (enabled_only) parts.push(`accountEnabled eq true`);
        const graphFilter = parts.length > 0 ? parts.join(" and ") : undefined;
        const devices = await graphClient.listDevices(graphFilter, max_results);
        return toolResult(JSON.stringify(devices, null, 2));
      } catch (error) {
        return toolResult(`Error listing devices: ${error}`, true);
      }
    },
  );

  // ── Get Device ──────────────────────────────────────────────────────
  server.tool(
    "get_device",
    "Get full details of a specific Entra ID device by its object ID.",
    {
      id: z
        .string()
        .describe("Device object ID (GUID) from Azure AD / Entra ID"),
    },
    async ({ id }) => {
      try {
        const device = await graphClient.getDevice(id);
        return toolResult(JSON.stringify(device, null, 2));
      } catch (error) {
        return toolResult(`Error retrieving device: ${error}`, true);
      }
    },
  );

  // ── List Service Principals ─────────────────────────────────────────
  server.tool(
    "list_service_principals",
    "List app registrations and service principals (enterprise applications) in Azure AD / Entra ID.",
    {
      filter: z
        .string()
        .optional()
        .describe("Filter by display name (partial match)"),
      type: z
        .string()
        .optional()
        .describe(
          "Filter by service principal type: Application, ManagedIdentity, Legacy, SocialIdp",
        ),
      max_results: z
        .number()
        .optional()
        .default(50)
        .describe("Maximum number of results to return (default: 50)"),
    },
    async ({ filter, type, max_results }) => {
      try {
        const parts: string[] = [];
        if (filter) parts.push(`startsWith(displayName,'${filter}')`);
        if (type) parts.push(`servicePrincipalType eq '${type}'`);
        const graphFilter = parts.length > 0 ? parts.join(" and ") : undefined;
        const sps = await graphClient.listServicePrincipals(
          graphFilter,
          max_results,
        );
        return toolResult(JSON.stringify(sps, null, 2));
      } catch (error) {
        return toolResult(`Error listing service principals: ${error}`, true);
      }
    },
  );

  // ── Get User Sign-In Activity ───────────────────────────────────────
  server.tool(
    "get_user_sign_in_activity",
    "Get last sign-in information for a user in Azure AD / Entra ID. Requires AuditLog.Read.All permission.",
    {
      identifier: z
        .string()
        .describe(
          "User UPN (e.g. user@company.com) or object ID to retrieve sign-in activity for",
        ),
    },
    async ({ identifier }) => {
      try {
        const activity = await graphClient.getSignInActivity(identifier);
        return toolResult(JSON.stringify(activity, null, 2));
      } catch (error) {
        return toolResult(
          `Error retrieving sign-in activity: ${error}`,
          true,
        );
      }
    },
  );
}
