import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AdClient } from "../ad-client.js";

function toolResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], isError };
}

// Convert Windows FILETIME (100-nanosecond intervals since 1601-01-01) to ISO date string
function windowsFileTimeToDate(fileTime: string | undefined): string {
  if (!fileTime || fileTime === "0") return "Never";
  try {
    const ft = BigInt(fileTime);
    // Windows epoch starts Jan 1, 1601; Unix epoch Jan 1, 1970
    // Difference is 116444736000000000 100-ns intervals
    const unixMs = (ft - BigInt("116444736000000000")) / BigInt(10000);
    return new Date(Number(unixMs)).toISOString();
  } catch {
    return fileTime;
  }
}

function enrichComputer(entry: Record<string, unknown>): Record<string, unknown> {
  const lastLogon = entry["lastLogon"] as string | undefined;
  if (lastLogon !== undefined) {
    entry["lastLogon_date"] = windowsFileTimeToDate(lastLogon);
  }
  return entry;
}

export function registerComputerTools(
  server: McpServer,
  adClient: AdClient,
) {
  // ── List Computers ──────────────────────────────────────────────────
  server.tool(
    "list_computers",
    "List computer accounts in Active Directory with OS, last logon, and OU information.",
    {
      filter: z
        .string()
        .optional()
        .describe("Filter by computer name (partial match)"),
      os: z
        .string()
        .optional()
        .describe(
          "Filter by operating system (partial match, e.g. 'Windows Server 2022', 'Windows 10')",
        ),
      max_results: z
        .number()
        .optional()
        .default(50)
        .describe("Maximum number of results to return (default: 50)"),
    },
    async ({ filter, os, max_results }) => {
      try {
        const parts: string[] = [];
        if (filter) parts.push(`(cn=*${filter}*)`);
        if (os) parts.push(`(operatingSystem=*${os}*)`);
        const ldapFilter = parts.length > 0 ? parts.join("") : undefined;
        const computers = await adClient.searchComputers(ldapFilter);
        const limited = computers
          .slice(0, max_results)
          .map((c) => enrichComputer({ ...c }));
        return toolResult(JSON.stringify(limited, null, 2));
      } catch (error) {
        return toolResult(`Error listing computers: ${error}`, true);
      }
    },
  );

  // ── Get Computer ────────────────────────────────────────────────────
  server.tool(
    "get_computer",
    "Get full details of a specific computer account by name.",
    {
      name: z
        .string()
        .describe("Computer name (CN or NetBIOS name, without trailing $)"),
    },
    async ({ name }) => {
      try {
        const computer = await adClient.getComputer(name);
        if (!computer) {
          return toolResult(`Computer not found: ${name}`, true);
        }
        const enriched = enrichComputer({ ...computer });
        return toolResult(JSON.stringify(enriched, null, 2));
      } catch (error) {
        return toolResult(`Error retrieving computer: ${error}`, true);
      }
    },
  );

  // ── Search Computers ────────────────────────────────────────────────
  server.tool(
    "search_computers",
    "Search computer accounts by name, operating system, or organizational unit path.",
    {
      name: z
        .string()
        .optional()
        .describe("Search by computer name (partial match)"),
      os: z
        .string()
        .optional()
        .describe("Search by operating system (partial match)"),
      ou: z
        .string()
        .optional()
        .describe(
          "Filter by OU path — matches computers whose DN contains this string (e.g. 'OU=Servers')",
        ),
      description: z
        .string()
        .optional()
        .describe("Search by description (partial match)"),
      dns_name: z
        .string()
        .optional()
        .describe("Search by DNS hostname (partial match)"),
      max_results: z
        .number()
        .optional()
        .default(50)
        .describe("Maximum number of results"),
    },
    async ({ name, os, ou, description, dns_name, max_results }) => {
      try {
        const parts: string[] = [];
        if (name) parts.push(`(cn=*${name}*)`);
        if (os) parts.push(`(operatingSystem=*${os}*)`);
        if (description) parts.push(`(description=*${description}*)`);
        if (dns_name) parts.push(`(dNSHostName=*${dns_name}*)`);
        const ldapFilter = parts.length > 0 ? parts.join("") : undefined;
        let computers = await adClient.searchComputers(ldapFilter);
        // OU filtering is done post-search on distinguishedName
        if (ou) {
          const ouLower = ou.toLowerCase();
          computers = computers.filter((c) => {
            const dn = String(c["distinguishedName"] ?? c["dn"] ?? "");
            return dn.toLowerCase().includes(ouLower);
          });
        }
        const limited = computers
          .slice(0, max_results)
          .map((c) => enrichComputer({ ...c }));
        return toolResult(JSON.stringify(limited, null, 2));
      } catch (error) {
        return toolResult(`Error searching computers: ${error}`, true);
      }
    },
  );
}
