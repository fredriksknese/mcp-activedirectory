import { Client, type SearchOptions } from "ldapts";
import * as tls from "tls";

export interface AdConfig {
  host: string;
  port: number;
  useSSL: boolean;
  bindDN: string;
  bindPassword: string;
  baseDN: string;
  allowSelfSigned: boolean;
}

export interface LdapEntry {
  [key: string]: string | string[];
}

const USER_ATTRIBUTES = [
  "cn",
  "sAMAccountName",
  "displayName",
  "mail",
  "userPrincipalName",
  "department",
  "title",
  "telephoneNumber",
  "mobile",
  "manager",
  "memberOf",
  "userAccountControl",
  "lastLogon",
  "whenCreated",
  "whenChanged",
  "description",
  "distinguishedName",
  "objectGUID",
];

const GROUP_ATTRIBUTES = [
  "cn",
  "sAMAccountName",
  "displayName",
  "description",
  "member",
  "memberOf",
  "mail",
  "groupType",
  "managedBy",
  "distinguishedName",
  "objectGUID",
  "whenCreated",
];

const COMPUTER_ATTRIBUTES = [
  "cn",
  "sAMAccountName",
  "dNSHostName",
  "operatingSystem",
  "operatingSystemVersion",
  "lastLogon",
  "whenCreated",
  "distinguishedName",
  "description",
  "objectGUID",
];

// UAC flag bitmask definitions
const UAC_FLAGS: Record<number, string> = {
  0x0001: "SCRIPT",
  0x0002: "DISABLED",
  0x0008: "HOMEDIR_REQUIRED",
  0x0010: "LOCKOUT",
  0x0020: "PASSWORD_NOT_REQUIRED",
  0x0040: "PASSWORD_CANT_CHANGE",
  0x0080: "ENCRYPTED_TEXT_PWD_ALLOWED",
  0x0100: "TEMP_DUPLICATE_ACCOUNT",
  0x0200: "NORMAL_ACCOUNT",
  0x0800: "INTERDOMAIN_TRUST_ACCOUNT",
  0x1000: "WORKSTATION_TRUST_ACCOUNT",
  0x2000: "SERVER_TRUST_ACCOUNT",
  0x10000: "DONT_EXPIRE_PASSWORD",
  0x20000: "MNS_LOGON_ACCOUNT",
  0x40000: "SMARTCARD_REQUIRED",
  0x80000: "TRUSTED_FOR_DELEGATION",
  0x100000: "NOT_DELEGATED",
  0x200000: "USE_DES_KEY_ONLY",
  0x400000: "DONT_REQ_PREAUTH",
  0x800000: "PASSWORD_EXPIRED",
  0x1000000: "TRUSTED_TO_AUTH_FOR_DELEGATION",
  0x4000000: "PARTIAL_SECRETS_ACCOUNT",
};

export function formatUserAccountControl(uac: number): string {
  const flags: string[] = [];
  for (const [flagValue, flagName] of Object.entries(UAC_FLAGS)) {
    if (uac & parseInt(flagValue)) {
      flags.push(flagName);
    }
  }
  return flags.length > 0 ? flags.join(", ") : "NONE";
}

function normalizeAttr(value: string | string[] | Buffer | Buffer[] | undefined): string {
  if (value === undefined || value === null) return "";
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  if (Array.isArray(value)) {
    const first = value[0];
    if (first === undefined) return "";
    if (Buffer.isBuffer(first)) return first.toString("utf8");
    return String(first);
  }
  return String(value);
}

function normalizeAttrArray(value: string | string[] | Buffer | Buffer[] | undefined): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) {
    return value.map((v) => (Buffer.isBuffer(v) ? v.toString("utf8") : String(v)));
  }
  if (Buffer.isBuffer(value)) return [value.toString("utf8")];
  return [String(value)];
}

function entryToLdapEntry(raw: Record<string, unknown>): LdapEntry {
  const result: LdapEntry = {};
  for (const key of Object.keys(raw)) {
    if (key === "dn") {
      result["dn"] = normalizeAttr(raw[key] as string);
      continue;
    }
    const val = raw[key] as string | string[] | Buffer | Buffer[] | undefined;
    if (Array.isArray(val) && val.length > 1) {
      result[key] = normalizeAttrArray(val);
    } else {
      result[key] = normalizeAttr(val);
    }
  }
  return result;
}

export class AdClient {
  private client: Client;
  private bound = false;

  constructor(private config: AdConfig) {
    const tlsOptions: tls.ConnectionOptions | undefined = config.useSSL
      ? { rejectUnauthorized: !config.allowSelfSigned }
      : undefined;

    this.client = new Client({
      url: `${config.useSSL ? "ldaps" : "ldap"}://${config.host}:${config.port}`,
      tlsOptions,
    });
  }

  private async ensureBound(): Promise<void> {
    if (!this.bound) {
      await this.client.bind(this.config.bindDN, this.config.bindPassword);
      this.bound = true;
    }
  }

  private async search(
    filter: string,
    attributes: string[],
    base?: string,
  ): Promise<LdapEntry[]> {
    await this.ensureBound();

    const opts: SearchOptions = {
      filter,
      attributes,
      scope: "sub",
      sizeLimit: 1000,
    };

    const { searchEntries } = await this.client.search(
      base ?? this.config.baseDN,
      opts,
    );

    return searchEntries.map((entry) => entryToLdapEntry(entry as unknown as Record<string, unknown>));
  }

  async searchUsers(
    filter?: string,
    attributes?: string[],
  ): Promise<LdapEntry[]> {
    const ldapFilter = filter
      ? `(&(objectClass=user)(objectCategory=person)${filter})`
      : "((&(objectClass=user)(objectCategory=person)))";
    return this.search(ldapFilter, attributes ?? USER_ATTRIBUTES);
  }

  async getUser(samAccountName: string): Promise<LdapEntry | null> {
    const filter = `(&(objectClass=user)(objectCategory=person)(sAMAccountName=${escapeLdap(samAccountName)}))`;
    const results = await this.search(filter, USER_ATTRIBUTES);
    return results[0] ?? null;
  }

  async searchGroups(filter?: string): Promise<LdapEntry[]> {
    const ldapFilter = filter
      ? `(&(objectClass=group)${filter})`
      : "(objectClass=group)";
    return this.search(ldapFilter, GROUP_ATTRIBUTES);
  }

  async getGroup(name: string): Promise<LdapEntry | null> {
    const filter = `(&(objectClass=group)(|(cn=${escapeLdap(name)})(sAMAccountName=${escapeLdap(name)})))`;
    const results = await this.search(filter, GROUP_ATTRIBUTES);
    return results[0] ?? null;
  }

  async getGroupMembers(groupDn: string): Promise<LdapEntry[]> {
    const filter = `(&(objectClass=user)(memberOf=${escapeLdap(groupDn)}))`;
    return this.search(filter, USER_ATTRIBUTES);
  }

  async searchComputers(filter?: string): Promise<LdapEntry[]> {
    const ldapFilter = filter
      ? `(&(objectClass=computer)${filter})`
      : "(objectClass=computer)";
    return this.search(ldapFilter, COMPUTER_ATTRIBUTES);
  }

  async getComputer(name: string): Promise<LdapEntry | null> {
    const filter = `(&(objectClass=computer)(|(cn=${escapeLdap(name)})(sAMAccountName=${escapeLdap(name)}$)))`;
    const results = await this.search(filter, COMPUTER_ATTRIBUTES);
    return results[0] ?? null;
  }

  async searchOUs(filter?: string): Promise<LdapEntry[]> {
    const ldapFilter = filter
      ? `(&(objectClass=organizationalUnit)${filter})`
      : "(objectClass=organizationalUnit)";
    return this.search(ldapFilter, [
      "ou",
      "distinguishedName",
      "description",
      "whenCreated",
      "whenChanged",
      "managedBy",
      "objectGUID",
    ]);
  }

  async getUserGroups(userDn: string): Promise<LdapEntry[]> {
    const filter = `(&(objectClass=group)(member=${escapeLdap(userDn)}))`;
    return this.search(filter, GROUP_ATTRIBUTES);
  }

  async disconnect(): Promise<void> {
    if (this.bound) {
      await this.client.unbind();
      this.bound = false;
    }
  }
}

/**
 * Escape special characters in LDAP filter values per RFC 4515.
 */
function escapeLdap(value: string): string {
  return value
    .replace(/\\/g, "\\5c")
    .replace(/\*/g, "\\2a")
    .replace(/\(/g, "\\28")
    .replace(/\)/g, "\\29")
    .replace(/\0/g, "\\00");
}
