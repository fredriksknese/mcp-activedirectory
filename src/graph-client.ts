export interface AzureConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}

export interface GraphUser {
  id: string;
  displayName?: string;
  userPrincipalName?: string;
  mail?: string;
  givenName?: string;
  surname?: string;
  jobTitle?: string;
  department?: string;
  officeLocation?: string;
  mobilePhone?: string;
  businessPhones?: string[];
  accountEnabled?: boolean;
  createdDateTime?: string;
  lastPasswordChangeDateTime?: string;
  signInActivity?: {
    lastSignInDateTime?: string;
    lastNonInteractiveSignInDateTime?: string;
  };
  [key: string]: unknown;
}

export interface GraphGroup {
  id: string;
  displayName?: string;
  description?: string;
  mail?: string;
  mailEnabled?: boolean;
  securityEnabled?: boolean;
  groupTypes?: string[];
  createdDateTime?: string;
  membershipRule?: string;
  [key: string]: unknown;
}

export interface GraphDevice {
  id: string;
  displayName?: string;
  deviceId?: string;
  operatingSystem?: string;
  operatingSystemVersion?: string;
  trustType?: string;
  accountEnabled?: boolean;
  approximateLastSignInDateTime?: string;
  registrationDateTime?: string;
  isCompliant?: boolean;
  isManaged?: boolean;
  [key: string]: unknown;
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  token_type: string;
}

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";

export class GraphClient {
  private accessToken: string | null = null;
  private tokenExpiry: number = 0;

  constructor(private config: AzureConfig) {}

  private async getToken(): Promise<string> {
    const now = Date.now();
    // Refresh token 60 seconds before expiry
    if (this.accessToken && now < this.tokenExpiry - 60000) {
      return this.accessToken;
    }

    const url = `https://login.microsoftonline.com/${this.config.tenantId}/oauth2/v2.0/token`;
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      scope: "https://graph.microsoft.com/.default",
    });

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to obtain access token (${response.status}): ${text}`);
    }

    const data = (await response.json()) as TokenResponse;
    this.accessToken = data.access_token;
    this.tokenExpiry = now + data.expires_in * 1000;
    return this.accessToken;
  }

  private async request<T>(
    path: string,
    params?: Record<string, string>,
  ): Promise<T> {
    const token = await this.getToken();
    const url = new URL(`${GRAPH_BASE}/${path}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
    }

    const response = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Graph API error (${response.status}): ${text}`);
    }

    return response.json() as Promise<T>;
  }

  private async pagedRequest<T>(
    path: string,
    params?: Record<string, string>,
  ): Promise<T[]> {
    const data = await this.request<{ value: T[]; "@odata.nextLink"?: string }>(
      path,
      params,
    );
    return data.value ?? [];
  }

  async listUsers(filter?: string, top?: number): Promise<GraphUser[]> {
    const params: Record<string, string> = {
      $top: String(top ?? 50),
      $select:
        "id,displayName,userPrincipalName,mail,givenName,surname,jobTitle,department,officeLocation,mobilePhone,businessPhones,accountEnabled,createdDateTime,lastPasswordChangeDateTime",
    };
    if (filter) params["$filter"] = filter;
    return this.pagedRequest<GraphUser>("users", params);
  }

  async getUser(id: string): Promise<GraphUser> {
    return this.request<GraphUser>(`users/${encodeURIComponent(id)}`, {
      $select:
        "id,displayName,userPrincipalName,mail,givenName,surname,jobTitle,department,officeLocation,mobilePhone,businessPhones,accountEnabled,createdDateTime,lastPasswordChangeDateTime,signInActivity",
    });
  }

  async listGroups(filter?: string, top?: number): Promise<GraphGroup[]> {
    const params: Record<string, string> = {
      $top: String(top ?? 50),
      $select:
        "id,displayName,description,mail,mailEnabled,securityEnabled,groupTypes,createdDateTime,membershipRule",
    };
    if (filter) params["$filter"] = filter;
    return this.pagedRequest<GraphGroup>("groups", params);
  }

  async getGroup(id: string): Promise<GraphGroup> {
    return this.request<GraphGroup>(`groups/${encodeURIComponent(id)}`, {
      $select:
        "id,displayName,description,mail,mailEnabled,securityEnabled,groupTypes,createdDateTime,membershipRule,visibility",
    });
  }

  async getGroupMembers(groupId: string): Promise<GraphUser[]> {
    return this.pagedRequest<GraphUser>(
      `groups/${encodeURIComponent(groupId)}/members`,
      {
        $select:
          "id,displayName,userPrincipalName,mail,jobTitle,department,accountEnabled",
      },
    );
  }

  async getUserGroups(userId: string): Promise<GraphGroup[]> {
    return this.pagedRequest<GraphGroup>(
      `users/${encodeURIComponent(userId)}/memberOf`,
      {
        $select:
          "id,displayName,description,mail,securityEnabled,groupTypes",
      },
    );
  }

  async listDevices(filter?: string, top?: number): Promise<GraphDevice[]> {
    const params: Record<string, string> = {
      $top: String(top ?? 50),
      $select:
        "id,displayName,deviceId,operatingSystem,operatingSystemVersion,trustType,accountEnabled,approximateLastSignInDateTime,registrationDateTime,isCompliant,isManaged",
    };
    if (filter) params["$filter"] = filter;
    return this.pagedRequest<GraphDevice>("devices", params);
  }

  async getDevice(id: string): Promise<GraphDevice> {
    return this.request<GraphDevice>(`devices/${encodeURIComponent(id)}`, {
      $select:
        "id,displayName,deviceId,operatingSystem,operatingSystemVersion,trustType,accountEnabled,approximateLastSignInDateTime,registrationDateTime,isCompliant,isManaged,manufacturer,model,mdmAppId,profileType",
    });
  }

  async listServicePrincipals(filter?: string, top?: number): Promise<unknown[]> {
    const params: Record<string, string> = {
      $top: String(top ?? 50),
      $select:
        "id,displayName,appId,servicePrincipalType,accountEnabled,createdDateTime,description,tags,appOwnerOrganizationId",
    };
    if (filter) params["$filter"] = filter;
    return this.pagedRequest<unknown>("servicePrincipals", params);
  }

  async getSignInActivity(userId: string): Promise<unknown> {
    return this.request<unknown>(`users/${encodeURIComponent(userId)}`, {
      $select: "id,displayName,userPrincipalName,signInActivity",
    });
  }
}
