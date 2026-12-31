export type WhatsAppMetaOutcome = 'definite' | 'ambiguous';

export class WhatsAppMetaError extends Error {
  constructor(
    message: string,
    public readonly outcome: WhatsAppMetaOutcome,
    public readonly httpStatus?: number,
    public readonly metaCode?: number
  ) {
    super(message);
    this.name = 'WhatsAppMetaError';
  }
}

export interface WhatsAppMetaCredentials {
  readonly apiVersion: string;
  readonly accessToken: string;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateId(value: string): void {
  if (!/^\d+$/.test(value)) throw new Error('Invalid WhatsApp Meta ID.');
}

function validateVersion(value: string): void {
  if (!/^v\d+\.\d+$/.test(value)) throw new Error('Invalid Meta Graph API version.');
}

export class WhatsAppMetaClient {
  constructor(private readonly request: typeof fetch = fetch, private readonly timeoutMs = 15000) {}

  async getObject(credentials: WhatsAppMetaCredentials, id: string, fields: string[]): Promise<JsonRecord> {
    validateId(id);
    const url = this.url(credentials.apiVersion, id);
    url.searchParams.set('fields', fields.join(','));
    return this.execute(credentials, url, 'GET');
  }

  async getTemplates(credentials: WhatsAppMetaCredentials, businessAccountId: string): Promise<JsonRecord[]> {
    return this.getEdge(credentials, businessAccountId, 'message_templates', 'id,name,category,language,status,components');
  }

  async getPhoneNumbers(credentials: WhatsAppMetaCredentials, businessAccountId: string): Promise<JsonRecord[]> {
    return this.getEdge(credentials, businessAccountId, 'phone_numbers', 'id,display_phone_number');
  }

  private async getEdge(
    credentials: WhatsAppMetaCredentials, businessAccountId: string, edge: 'message_templates' | 'phone_numbers', fields: string
  ): Promise<JsonRecord[]> {
    validateId(businessAccountId);
    const templates: JsonRecord[] = [];
    const seen = new Set<string>();
    let after: string | undefined;
    for (;;) {
      const url = this.url(credentials.apiVersion, `${businessAccountId}/${edge}`);
      url.searchParams.set('limit', '100');
      url.searchParams.set('fields', fields);
      if (after) url.searchParams.set('after', after);
      const result = await this.execute(credentials, url, 'GET');
      if (!Array.isArray(result.data) || !result.data.every(isRecord)) {
        throw new WhatsAppMetaError('Meta returned an invalid list.', 'definite');
      }
      templates.push(...result.data);
      if (!isRecord(result.paging) || !result.paging.next) return templates;
      const cursor = isRecord(result.paging.cursors) ? result.paging.cursors.after : undefined;
      if (typeof cursor !== 'string' || cursor === '' || seen.has(cursor)) {
        throw new WhatsAppMetaError('Meta returned invalid pagination.', 'definite');
      }
      seen.add(cursor);
      after = cursor;
    }
  }

  async sendMessage(credentials: WhatsAppMetaCredentials, phoneNumberId: string, body: JsonRecord): Promise<string> {
    validateId(phoneNumberId);
    const result = await this.execute(credentials, this.url(credentials.apiVersion, `${phoneNumberId}/messages`), 'POST', body);
    if (!Array.isArray(result.messages) || !isRecord(result.messages[0]) ||
        typeof result.messages[0].id !== 'string' || !result.messages[0].id) {
      throw new WhatsAppMetaError('Meta did not return a message ID; delivery outcome is unknown.', 'ambiguous');
    }
    return result.messages[0].id;
  }

  private url(version: string, path: string): URL {
    validateVersion(version);
    return new URL(`https://graph.facebook.com/${version}/${path}`);
  }

  private async execute(
    credentials: WhatsAppMetaCredentials,
    url: URL,
    method: 'GET' | 'POST',
    body?: JsonRecord
  ): Promise<JsonRecord> {
    if (!credentials.accessToken) throw new Error('WhatsApp access token is required.');
    let response: Response;
    try {
      response = await this.request(url, {
        method,
        headers: { Authorization: `Bearer ${credentials.accessToken}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new WhatsAppMetaError('Meta request failed; outcome may be unknown.', method === 'POST' ? 'ambiguous' : 'definite');
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new WhatsAppMetaError('Meta returned an invalid response.', method === 'POST' ? 'ambiguous' : 'definite', response.status);
    }
    if (!response.ok) {
      const error = isRecord(data) && isRecord(data.error) ? data.error : undefined;
      const code = error && typeof error.code === 'number' && Number.isSafeInteger(error.code) ? error.code : undefined;
      const ambiguous = method === 'POST' && (response.status >= 500 || response.status === 408 || response.status === 429);
      throw new WhatsAppMetaError('Meta WhatsApp request failed.', ambiguous ? 'ambiguous' : 'definite', response.status, code);
    }
    if (!isRecord(data)) {
      throw new WhatsAppMetaError('Meta returned an invalid response.', method === 'POST' ? 'ambiguous' : 'definite', response.status);
    }
    return data;
  }
}
