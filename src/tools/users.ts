import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AdClient, formatUserAccountControl } from "../ad-client.js";
import { GraphClient } from "../graph-client.js";

function toolResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], isError };
}

function sourceParam(adClient: AdClient | null, graphClient: GraphClient | null) {
  const choices = [] as ("ad" | "azure")[];
  if (adClient) choices.push("ad");
  if (graphClient) choices.push("azure");
  const defaultVal = adClient ? "ad" : "azure";
  return z
    .enum(["ad", "azure"] as [string, ...string[]])
    .optional()
    .default(defaultVal)
    .describe(
      `Data source: "ad" for on-prem LDAP, "azure" for Azure AD/Entra ID (available: ${choices.join(", ")})`,
    );
}

function enrichLdapUser(entry: Record<string, unknown>): Record<string, unknown> {
  const uacRaw = entry["userAccountControl"];
  if (uacRaw !== undefined && uacRaw !== "") {
    const uacNum = parseInt(String(uacRaw), 10);
    if (!isNaN(uacNum)) {
      entry["userAccountControl_decoded"] = formatUserAccountControl(uacNum);
    }
  }
  return entry;
}

export function registerUserTools(
  server: McpServer,
  adClient: AdClient | null,
  graphClient: GraphClient | null,
) {
  // ── List Users ──────────────────────────────────────────────────────
  server.tool(
    "list_users",
    "List Active Directory or Azure AD users with optional filters. Supports filtering by name, email, or department.",
    {
      filter: z
        .string()
        .optional()
        .describe("Filter string: name, email, or department to search for"),
      department: z
        .string()
        .optional()
        .describe("Filter by department (partial match)"),
      max_results: z
        .number()
        .optional()
        .default(50)
        .describe("Maximum number of results to return (default: 50)"),
      source: sourceParam(adClient, graphClient),
    },
    async ({ filter, department, max_results, source }) => {
      try {
        if (source === "azure" && graphClient) {
          const parts: string[] = [];
          if (filter) {
            parts.push(
              `(startsWith(displayName,'${filter}') or startsWith(userPrincipalName,'${filter}') or startsWith(mail,'${filter}'))`,
            );
          }
          if (department) {
            parts.push(`department eq '${department}'`);
          }
          const graphFilter = parts.length > 0 ? parts.join(" and ") : undefined;
          const users = await graphClient.listUsers(graphFilter, max_results);
          return toolResult(JSON.stringify(users, null, 2));
        }

        if (adClient) {
          const parts: string[] = [];
          if (filter) {
            parts.push(
              `(|(displayName=*${filter}*)(sAMAccountName=*${filter}*)(mail=*${filter}*))`,
            );
          }
          if (department) {
            parts.push(`(department=*${department}*)`);
          }
          const ldapFilter = parts.length > 0 ? parts.join("") : undefined;
          const users = await adClient.searchUsers(ldapFilter);
          const limited = users.slice(0, max_results);
          const enriched = limited.map((u) => enrichLdapUser({ ...u }));
          return toolResult(JSON.stringify(enriched, null, 2));
        }

        return toolResult("No data source available.", true);
      } catch (error) {
        return toolResult(`Error listing users: ${error}`, true);
      }
    },
  );

  // ── Get User ────────────────────────────────────────────────────────
  server.tool(
    "get_user",
    "Get full details of a specific user. For on-prem AD use sAMAccountName; for Azure AD use UPN or object ID.",
    {
      identifier: z
        .string()
        .describe(
          "sAMAccountName for on-prem AD, or UPN/object ID for Azure AD (e.g. jdoe or john.doe@company.com)",
        ),
      source: sourceParam(adClient, graphClient),
    },
    async ({ identifier, source }) => {
      try {
        if (source === "azure" && graphClient) {
          const user = await graphClient.getUser(identifier);
          return toolResult(JSON.stringify(user, null, 2));
        }

        if (adClient) {
          const user = await adClient.getUser(identifier);
          if (!user) {
            return toolResult(`User not found: ${identifier}`, true);
          }
          const enriched = enrichLdapUser({ ...user });
          return toolResult(JSON.stringify(enriched, null, 2));
        }

        return toolResult("No data source available.", true);
      } catch (error) {
        return toolResult(`Error retrieving user: ${error}`, true);
      }
    },
  );

  // ── Get User Groups ─────────────────────────────────────────────────
  server.tool(
    "get_user_groups",
    "List all groups a user is a member of (direct and via memberOf attribute).",
    {
      identifier: z
        .string()
        .describe(
          "sAMAccountName for on-prem AD, or UPN/object ID for Azure AD",
        ),
      source: sourceParam(adClient, graphClient),
    },
    async ({ identifier, source }) => {
      try {
        if (source === "azure" && graphClient) {
          const groups = await graphClient.getUserGroups(identifier);
          return toolResult(JSON.stringify(groups, null, 2));
        }

        if (adClient) {
          // First resolve DN from sAMAccountName
          const user = await adClient.getUser(identifier);
          if (!user) {
            return toolResult(`User not found: ${identifier}`, true);
          }
          const dn =
            String(user["distinguishedName"] ?? user["dn"] ?? "");
          if (!dn) {
            return toolResult(
              `Could not determine DN for user: ${identifier}`,
              true,
            );
          }
          const groups = await adClient.getUserGroups(dn);
          return toolResult(JSON.stringify(groups, null, 2));
        }

        return toolResult("No data source available.", true);
      } catch (error) {
        return toolResult(`Error retrieving user groups: ${error}`, true);
      }
    },
  );

  // ── Search Users ────────────────────────────────────────────────────
  server.tool(
    "search_users",
    "Advanced user search by any field: name, email, department, job title, or phone number.",
    {
      name: z.string().optional().describe("Search by display name or CN (partial match)"),
      email: z.string().optional().describe("Search by email address (partial match)"),
      department: z.string().optional().describe("Search by department (partial match)"),
      title: z.string().optional().describe("Search by job title (partial match)"),
      phone: z.string().optional().describe("Search by telephone number (partial match)"),
      upn: z
        .string()
        .optional()
        .describe("Search by User Principal Name (partial match)"),
      max_results: z
        .number()
        .optional()
        .default(50)
        .describe("Maximum number of results"),
      source: sourceParam(adClient, graphClient),
    },
    async ({ name, email, department, title, phone, upn, max_results, source }) => {
      try {
        if (source === "azure" && graphClient) {
          const parts: string[] = [];
          if (name) parts.push(`startsWith(displayName,'${name}')`);
          if (email) parts.push(`startsWith(mail,'${email}')`);
          if (department) parts.push(`department eq '${department}'`);
          if (title) parts.push(`jobTitle eq '${title}'`);
          if (upn) parts.push(`startsWith(userPrincipalName,'${upn}')`);
          const graphFilter = parts.length > 0 ? parts.join(" and ") : undefined;
          const users = await graphClient.listUsers(graphFilter, max_results);
          return toolResult(JSON.stringify(users, null, 2));
        }

        if (adClient) {
          const parts: string[] = [];
          if (name) parts.push(`(|(displayName=*${name}*)(cn=*${name}*))`);
          if (email) parts.push(`(mail=*${email}*)`);
          if (department) parts.push(`(department=*${department}*)`);
          if (title) parts.push(`(title=*${title}*)`);
          if (phone) {
            parts.push(
              `(|(telephoneNumber=*${phone}*)(mobile=*${phone}*))`,
            );
          }
          if (upn) parts.push(`(userPrincipalName=*${upn}*)`);
          const ldapFilter =
            parts.length > 0 ? parts.join("") : undefined;
          const users = await adClient.searchUsers(ldapFilter);
          const limited = users.slice(0, max_results);
          const enriched = limited.map((u) => enrichLdapUser({ ...u }));
          return toolResult(JSON.stringify(enriched, null, 2));
        }

        return toolResult("No data source available.", true);
      } catch (error) {
        return toolResult(`Error searching users: ${error}`, true);
      }
    },
  );
}
