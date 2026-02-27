import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AdClient, type LdapEntry } from "../ad-client.js";

function toolResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], isError };
}

function extractOuName(dn: string): string {
  const match = /^OU=([^,]+)/.exec(dn);
  return match ? match[1] : dn;
}

function extractParentPath(dn: string): string {
  const firstComma = dn.indexOf(",");
  return firstComma >= 0 ? dn.substring(firstComma + 1) : "";
}

function enrichOU(entry: LdapEntry): Record<string, unknown> {
  const dn = String(entry["distinguishedName"] ?? entry["dn"] ?? "");
  return {
    ...entry,
    ou_name: extractOuName(dn),
    parent_path: extractParentPath(dn),
  };
}

export function registerOuTools(
  server: McpServer,
  adClient: AdClient,
) {
  // ── List OUs ────────────────────────────────────────────────────────
  server.tool(
    "list_ous",
    "List organizational units (OUs) in Active Directory with their full path and details.",
    {
      filter: z
        .string()
        .optional()
        .describe("Filter by OU name (partial match)"),
      max_results: z
        .number()
        .optional()
        .default(100)
        .describe("Maximum number of results to return (default: 100)"),
    },
    async ({ filter, max_results }) => {
      try {
        const ldapFilter = filter ? `(ou=*${filter}*)` : undefined;
        const ous = await adClient.searchOUs(ldapFilter);
        const limited = ous.slice(0, max_results).map(enrichOU);
        // Sort by DN depth (shallower first) then alphabetically
        limited.sort((a, b) => {
          const aDn = String(a["distinguishedName"] ?? "");
          const bDn = String(b["distinguishedName"] ?? "");
          const aDepth = (aDn.match(/OU=/gi) || []).length;
          const bDepth = (bDn.match(/OU=/gi) || []).length;
          if (aDepth !== bDepth) return aDepth - bDepth;
          return aDn.localeCompare(bDn);
        });
        return toolResult(JSON.stringify(limited, null, 2));
      } catch (error) {
        return toolResult(`Error listing OUs: ${error}`, true);
      }
    },
  );

  // ── Get OU ──────────────────────────────────────────────────────────
  server.tool(
    "get_ou",
    "Get details of a specific organizational unit including child object counts.",
    {
      name: z
        .string()
        .describe(
          "OU name (ou attribute value, e.g. 'Servers') or partial distinguished name",
        ),
    },
    async ({ name }) => {
      try {
        const ldapFilter = `(|(ou=${name})(ou=*${name}*))`;
        const ous = await adClient.searchOUs(ldapFilter);
        if (ous.length === 0) {
          return toolResult(`OU not found: ${name}`, true);
        }
        const ou = ous[0];
        const enriched = enrichOU(ou);
        return toolResult(JSON.stringify(enriched, null, 2));
      } catch (error) {
        return toolResult(`Error retrieving OU: ${error}`, true);
      }
    },
  );

  // ── Search OUs ──────────────────────────────────────────────────────
  server.tool(
    "search_ous",
    "Search organizational units by name or description.",
    {
      name: z
        .string()
        .optional()
        .describe("Search by OU name (partial match)"),
      description: z
        .string()
        .optional()
        .describe("Search by description (partial match)"),
      parent: z
        .string()
        .optional()
        .describe(
          "Filter by parent path — matches OUs whose DN contains this string (e.g. 'DC=corp,DC=example,DC=com')",
        ),
      max_results: z
        .number()
        .optional()
        .default(100)
        .describe("Maximum number of results"),
    },
    async ({ name, description, parent, max_results }) => {
      try {
        const parts: string[] = [];
        if (name) parts.push(`(ou=*${name}*)`);
        if (description) parts.push(`(description=*${description}*)`);
        const ldapFilter = parts.length > 0 ? parts.join("") : undefined;
        let ous = await adClient.searchOUs(ldapFilter);

        // Parent path filtering is done post-search on distinguishedName
        if (parent) {
          const parentLower = parent.toLowerCase();
          ous = ous.filter((o) => {
            const dn = String(o["distinguishedName"] ?? o["dn"] ?? "");
            return dn.toLowerCase().includes(parentLower);
          });
        }

        const limited = ous.slice(0, max_results).map(enrichOU);
        limited.sort((a, b) => {
          const aDn = String(a["distinguishedName"] ?? "");
          const bDn = String(b["distinguishedName"] ?? "");
          const aDepth = (aDn.match(/OU=/gi) || []).length;
          const bDepth = (bDn.match(/OU=/gi) || []).length;
          if (aDepth !== bDepth) return aDepth - bDepth;
          return aDn.localeCompare(bDn);
        });

        return toolResult(JSON.stringify(limited, null, 2));
      } catch (error) {
        return toolResult(`Error searching OUs: ${error}`, true);
      }
    },
  );
}
