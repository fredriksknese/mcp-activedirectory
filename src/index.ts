#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AdClient } from "./ad-client.js";
import { GraphClient } from "./graph-client.js";
import { registerUserTools } from "./tools/users.js";
import { registerGroupTools } from "./tools/groups.js";
import { registerComputerTools } from "./tools/computers.js";
import { registerOuTools } from "./tools/ous.js";
import { registerAzureTools } from "./tools/azure.js";

function getConfig() {
  const adHost = process.env.AD_HOST;
  const azureTenantId = process.env.AZURE_TENANT_ID;

  if (!adHost && !azureTenantId) {
    console.error(
      "At least one of AD_HOST (on-prem LDAP) or AZURE_TENANT_ID (Azure AD) must be set",
    );
    process.exit(1);
  }

  return {
    ad: adHost
      ? {
          host: adHost,
          port: parseInt(process.env.AD_PORT ?? "389"),
          useSSL: process.env.AD_USE_SSL === "true",
          bindDN: process.env.AD_BIND_DN ?? "",
          bindPassword: process.env.AD_BIND_PASSWORD ?? "",
          baseDN: process.env.AD_BASE_DN ?? "",
          allowSelfSigned: process.env.AD_ALLOW_SELF_SIGNED !== "false",
        }
      : null,
    azure: azureTenantId
      ? {
          tenantId: azureTenantId,
          clientId: process.env.AZURE_CLIENT_ID ?? "",
          clientSecret: process.env.AZURE_CLIENT_SECRET ?? "",
        }
      : null,
  };
}

async function main() {
  const config = getConfig();

  const adClient = config.ad ? new AdClient(config.ad) : null;
  const graphClient = config.azure ? new GraphClient(config.azure) : null;

  const server = new McpServer({
    name: "activedirectory",
    version: "1.0.0",
  });

  registerUserTools(server, adClient, graphClient);
  registerGroupTools(server, adClient, graphClient);

  if (adClient) {
    registerComputerTools(server, adClient);
    registerOuTools(server, adClient);
  }

  if (graphClient) {
    registerAzureTools(server, graphClient);
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error("Active Directory MCP server running");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
