import { fetchJmapSession, postJmap, rebaseApiUrl, type JmapFetchOptions } from './jmap-api';

/**
 * A JMAP request to a mail server at `<serverUrl>/jmap/`. Where that answers
 * 404 (path prefix, non-Stalwart URL layout, #627), once more at the apiUrl
 * its session names, on the same host.
 */
export async function postJmapToServer(serverUrl: string, authHeader: string, body: string, options: JmapFetchOptions): Promise<Response> {
  const directUrl = `${serverUrl}/jmap/`;
  const response = await postJmap(directUrl, authHeader, body, options);
  if (response.status !== 404) return response;
  const apiUrl = rebaseApiUrl(await fetchJmapSession(serverUrl, authHeader, options), serverUrl);
  return apiUrl && apiUrl !== directUrl ? postJmap(apiUrl, authHeader, body, options) : response;
}
