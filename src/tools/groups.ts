import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AdClient, type LdapEntry } from "../ad-client.js";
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

// Decode the groupType bitmask for on-prem AD groups
function decodeGroupType(groupType: string | undefined): string {
  if (!groupType) return "Unknown";
  const val = parseInt(groupType, 10);
  if (isNaN(val)) return groupType;
  const parts: string[] = [];
  if (val & 0x80000000) parts.push("Security");
  else parts.push("Distribution");
  if (val & 0x00000002) parts.push("Global");
  else if (val & 0x00000004) parts.push("Domain Local");
  else if (val & 0x00000008) parts.push("Universal");
  return parts.join(" ");
}

async function expandNestedMembers(
  adClient: AdClient,
  groupDn: string,
  visited: Set<string>,
  depth: number,
): Promise<LdapEntry[]> {
  if (depth === 0 || visited.has(groupDn)) return [];
  visited.add(groupDn);

  const members = await adClient.getGroupMembers(groupDn);
  const nested: LdapEntry[] = [];

  // Also find sub-groups
  const subGroupFilter = `(memberOf=${groupDn})`;
  const subGroups = await adClient.searchGroups(subGroupFilter);
  for (const sg of subGroups) {
    const dn = String(sg["distinguishedName"] ?? sg["dn"] ?? "");
    if (dn && !visited.has(dn)) {
      const nestedMembers = await expandNestedMembers(
        adClient,
        dn,
        visited,
        depth - 1,
      );
      nested.push(...nestedMembers);
    }
  }

  return [...members, ...nested];
}

export function registerGroupTools(
  server: McpServer,
  adClient: AdClient | null,
  graphClient: GraphClient | null,
) {
  // ── List Groups ─────────────────────────────────────────────────────
  server.tool(
    "list_groups",
    "List Active Directory or Azure AD groups with optional name filter.",
    {
      filter: z
        .string()
        .optional()
        .describe("Filter by group name (partial match)"),
      max_results: z
        .number()
        .optional()
        .default(50)
        .describe("Maximum number of results to return (default: 50)"),
      source: sourceParam(adClient, graphClient),
    },
    async ({ filter, max_results, source }) => {
      try {
        if (source === "azure" && graphClient) {
          const graphFilter = filter
            ? `startsWith(displayName,'${filter}')`
            : undefined;
          const groups = await graphClient.listGroups(graphFilter, max_results);
          return toolResult(JSON.stringify(groups, null, 2));
        }

        if (adClient) {
          const ldapFilter = filter
            ? `(|(cn=*${filter}*)(sAMAccountName=*${filter}*))`
            : undefined;
          const groups = await adClient.searchGroups(ldapFilter);
          const limited = groups.slice(0, max_results).map((g) => ({
            ...g,
            groupType_decoded: decodeGroupType(String(g["groupType"] ?? "")),
          }));
          return toolResult(JSON.stringify(limited, null, 2));
        }

        return toolResult("No data source available.", true);
      } catch (error) {
        return toolResult(`Error listing groups: ${error}`, true);
      }
    },
  );

  // ── Get Group ───────────────────────────────────────────────────────
  server.tool(
    "get_group",
    "Get full details of a specific group including member count. For on-prem AD use CN or sAMAccountName; for Azure AD use display name or object ID.",
    {
      identifier: z
        .string()
        .describe(
          "Group name (CN/sAMAccountName) for on-prem AD, or display name/object ID for Azure AD",
        ),
      source: sourceParam(adClient, graphClient),
    },
    async ({ identifier, source }) => {
      try {
        if (source === "azure" && graphClient) {
          const group = await graphClient.getGroup(identifier);
          return toolResult(JSON.stringify(group, null, 2));
        }

        if (adClient) {
          const group = await adClient.getGroup(identifier);
          if (!group) {
            return toolResult(`Group not found: ${identifier}`, true);
          }
          const memberList = group["member"];
          const memberCount = Array.isArray(memberList)
            ? memberList.length
            : memberList
              ? 1
              : 0;
          const enriched = {
            ...group,
            groupType_decoded: decodeGroupType(
              String(group["groupType"] ?? ""),
            ),
            member_count: memberCount,
          };
          return toolResult(JSON.stringify(enriched, null, 2));
        }

        return toolResult("No data source available.", true);
      } catch (error) {
        return toolResult(`Error retrieving group: ${error}`, true);
      }
    },
  );

  // ── Get Group Members ───────────────────────────────────────────────
  server.tool(
    "get_group_members",
    "List all members of a group with user details. Supports recursive expansion of nested groups for on-prem AD.",
    {
      identifier: z
        .string()
        .describe(
          "Group name (CN/sAMAccountName) for on-prem AD, or display name/object ID for Azure AD",
        ),
      recursive: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Recursively expand nested groups to return all transitive members (on-prem AD only)",
        ),
      max_results: z
        .number()
        .optional()
        .default(200)
        .describe("Maximum number of members to return"),
      source: sourceParam(adClient, graphClient),
    },
    async ({ identifier, recursive, max_results, source }) => {
      try {
        if (source === "azure" && graphClient) {
          const members = await graphClient.getGroupMembers(identifier);
          const limited = members.slice(0, max_results);
          return toolResult(JSON.stringify(limited, null, 2));
        }

        if (adClient) {
          const group = await adClient.getGroup(identifier);
          if (!group) {
            return toolResult(`Group not found: ${identifier}`, true);
          }
          const dn = String(
            group["distinguishedName"] ?? group["dn"] ?? "",
          );
          if (!dn) {
            return toolResult(
              `Could not determine DN for group: ${identifier}`,
              true,
            );
          }

          let members: LdapEntry[];
          if (recursive) {
            const visited = new Set<string>();
            members = await expandNestedMembers(adClient, dn, visited, 5);
            // Deduplicate by DN
            const seen = new Set<string>();
            members = members.filter((m) => {
              const mDn = String(m["distinguishedName"] ?? m["dn"] ?? "");
              if (seen.has(mDn)) return false;
              seen.add(mDn);
              return true;
            });
          } else {
            members = await adClient.getGroupMembers(dn);
          }

          const limited = members.slice(0, max_results);
          return toolResult(JSON.stringify(limited, null, 2));
        }

        return toolResult("No data source available.", true);
      } catch (error) {
        return toolResult(`Error retrieving group members: ${error}`, true);
      }
    },
  );

  // ── Search Groups ───────────────────────────────────────────────────
  server.tool(
    "search_groups",
    "Search groups by name or description.",
    {
      name: z
        .string()
        .optional()
        .describe("Search by group name (partial match)"),
      description: z
        .string()
        .optional()
        .describe("Search by description (partial match, on-prem AD only)"),
      max_results: z
        .number()
        .optional()
        .default(50)
        .describe("Maximum number of results"),
      source: sourceParam(adClient, graphClient),
    },
    async ({ name, description, max_results, source }) => {
      try {
        if (source === "azure" && graphClient) {
          const parts: string[] = [];
          if (name) parts.push(`startsWith(displayName,'${name}')`);
          if (description) parts.push(`description eq '${description}'`);
          const graphFilter = parts.length > 0 ? parts.join(" and ") : undefined;
          const groups = await graphClient.listGroups(graphFilter, max_results);
          return toolResult(JSON.stringify(groups, null, 2));
        }

        if (adClient) {
          const parts: string[] = [];
          if (name) parts.push(`(|(cn=*${name}*)(sAMAccountName=*${name}*))`);
          if (description) parts.push(`(description=*${description}*)`);
          const ldapFilter = parts.length > 0 ? parts.join("") : undefined;
          const groups = await adClient.searchGroups(ldapFilter);
          const limited = groups.slice(0, max_results).map((g) => ({
            ...g,
            groupType_decoded: decodeGroupType(String(g["groupType"] ?? "")),
          }));
          return toolResult(JSON.stringify(limited, null, 2));
        }

        return toolResult("No data source available.", true);
      } catch (error) {
        return toolResult(`Error searching groups: ${error}`, true);
      }
    },
  );
}
