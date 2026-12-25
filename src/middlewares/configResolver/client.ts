export interface ResolveInput {
  apiKey?: string;
  configId?: string;
}

export async function fetchEnvelope(
  baseUrl: string,
  token: string | undefined,
  input: ResolveInput
): Promise<{ status: number; envelope?: any; error?: string }> {
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/internal/resolve`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { 'x-config-service-token': token } : {}),
    },
    body: JSON.stringify(input),
  });
  if (res.ok) {
    const body: any = await res.json();
    return { status: 200, envelope: body.data };
  }
  let error = 'resolve_failed';
  try {
    const body: any = await res.json();
    if (body?.error) error = body.error;
  } catch {
    // ignore
  }
  return { status: res.status, error };
}
