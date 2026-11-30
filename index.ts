import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 5000;
const FEED_TIMEOUT_MS = 10000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type CalendarSource = {
  id: string;
  listing_id: string;
  feed_url: string;
  etag: string | null;
  last_modified: string | null;
};

type CalendarEvent = {
  external_uid: string;
  start_date: string;
  end_date: string;
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isBlockedIpv4(address: string) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = octets;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 0 || b === 88 || b === 168))
    || (a === 198 && (b === 18 || b === 19 || b === 51))
    || (a === 203 && b === 0);
}

function isBlockedIpv6(address: string) {
  const normalized = address.toLowerCase().split("%")[0];
  if (normalized.includes("::ffff:")) return true;
  if (normalized === "::" || normalized === "::1") return true;
  if (/^(fc|fd|fe[89ab])/.test(normalized)) return true;
  const firstSegment = Number.parseInt(normalized.split(":")[0] || "0", 16);
  return firstSegment < 0x2000 || firstSegment > 0x3fff
    || normalized.startsWith("2001:db8:")
    || normalized.startsWith("2001:0:");
}

async function validateFeedUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password) {
    throw new Error("Calendar feeds must use HTTPS on the standard port.");
  }
  if (url.hostname.endsWith(".") || url.hostname === "localhost" || url.hostname.endsWith(".localhost")
    || url.hostname.endsWith(".local") || url.hostname.endsWith(".internal")) {
    throw new Error("The calendar host is not publicly routable.");
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":")) {
    throw new Error("Calendar feeds must use a public DNS hostname, not an IP address.");
  }

  const [ipv4, ipv6] = await Promise.all([
    Deno.resolveDns(hostname, "A").catch(() => [] as string[]),
    Deno.resolveDns(hostname, "AAAA").catch(() => [] as string[]),
  ]);
  if (ipv4.length === 0 && ipv6.length === 0) {
    throw new Error("The calendar host could not be resolved.");
  }
  if (ipv4.some(isBlockedIpv4) || ipv6.some(isBlockedIpv6)) {
    throw new Error("The calendar host resolves to a private or reserved address.");
  }
  return url;
}

function unfoldCalendarLines(contents: string) {
  return contents.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
}

function propertyMap(lines: string[]) {
  const properties = new Map<string, { params: string; value: string }>();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon < 1) continue;
    const nameAndParams = line.slice(0, colon);
    const separator = nameAndParams.indexOf(";");
    const name = (separator < 0 ? nameAndParams : nameAndParams.slice(0, separator)).toUpperCase();
    const params = separator < 0 ? "" : nameAndParams.slice(separator + 1).toUpperCase();
    if (["UID", "DTSTART", "DTEND", "STATUS", "TRANSP", "RRULE"].includes(name)) {
      properties.set(name, { params, value: line.slice(colon + 1).trim() });
    }
  }
  return properties;
}

function icalDate(value: string) {
  const match = /^(\d{4})(\d{2})(\d{2})/.exec(value);
  if (!match) throw new Error("An event contains an unsupported date.");
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  const parsedDate = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
    throw new Error("An event contains an invalid date.");
  }
  return date;
}

function decodeIcalText(value: string) {
  return value.replace(/\\[nN]/g, "\n").replace(/\\([\\,;])/g, "$1");
}

function parseCalendar(contents: string): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  const seenUids = new Set<string>();
  let eventLines: string[] | null = null;

  for (const line of unfoldCalendarLines(contents)) {
    if (line.toUpperCase() === "BEGIN:VEVENT") {
      if (eventLines) throw new Error("The calendar contains a nested event.");
      eventLines = [];
      continue;
    }
    if (line.toUpperCase() === "END:VEVENT") {
      if (!eventLines) continue;
      const properties = propertyMap(eventLines);
      eventLines = null;
      if (properties.has("RRULE")) {
        throw new Error("Recurring calendar events are not supported; use a reservation calendar with individual stays.");
      }
      if (properties.get("STATUS")?.value.toUpperCase() === "CANCELLED"
        || properties.get("TRANSP")?.value.toUpperCase() === "TRANSPARENT") continue;

      const uid = decodeIcalText(properties.get("UID")?.value ?? "");
      const start = properties.get("DTSTART");
      const end = properties.get("DTEND");
      if (!uid || !start || !end) {
        throw new Error("Every active calendar event must have a UID, start date, and end date.");
      }
      if (seenUids.has(uid)) throw new Error("The calendar contains duplicate event identifiers.");
      seenUids.add(uid);
      const startDate = icalDate(start.value);
      const endDate = icalDate(end.value);
      if (endDate <= startDate) throw new Error("A calendar event has an invalid date range.");
      events.push({ external_uid: uid, start_date: startDate, end_date: endDate });
      if (events.length > MAX_EVENTS) throw new Error("The calendar contains too many events.");
      continue;
    }
    if (eventLines) eventLines.push(line);
  }
  if (eventLines) throw new Error("The calendar contains an incomplete event.");
  return events;
}

function safeSyncError(error: unknown, feedUrl: string) {
  const message = error instanceof Error ? error.message : "The calendar feed could not be synchronized.";
  return message.replaceAll(feedUrl, "[calendar URL]").slice(0, 500);
}

async function synchronizeSource(admin: ReturnType<typeof createClient>, source: CalendarSource) {
  try {
    const url = await validateFeedUrl(source.feed_url);
    const headers = new Headers({ Accept: "text/calendar, text/plain;q=0.9, */*;q=0.1" });
    if (source.etag) headers.set("If-None-Match", source.etag);
    if (source.last_modified) headers.set("If-Modified-Since", source.last_modified);

    const response = await fetch(url, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
    if (response.status === 304) {
      const { error } = await admin.from("calendar_sources").update({
        last_synced_at: new Date().toISOString(),
        next_sync_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      }).eq("id", source.id);
      if (error) throw error;
      return { id: source.id, ok: true, unchanged: true };
    }
    if (!response.ok || response.status >= 300) {
      throw new Error(`Calendar server returned HTTP ${response.status}.`);
    }

    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > MAX_FEED_BYTES) throw new Error("Calendar feed exceeds the 2 MB size limit.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_FEED_BYTES) throw new Error("Calendar feed exceeds the 2 MB size limit.");
    const contents = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!contents.includes("BEGIN:VCALENDAR")) throw new Error("The response is not an iCalendar feed.");
    const events = parseCalendar(contents);

    const { error: syncError } = await admin.rpc("replace_calendar_feed_events", {
      p_source_id: source.id,
      p_events: events,
    });
    if (syncError) throw syncError;

    const updates: Record<string, string | null> = {
      etag: response.headers.get("etag"),
      last_modified: response.headers.get("last-modified"),
    };
    const { error } = await admin.from("calendar_sources").update(updates).eq("id", source.id);
    if (error) throw error;
    return { id: source.id, ok: true, imported: events.length };
  } catch (error) {
    const message = safeSyncError(error, source.feed_url);
    const { error: updateError } = await admin.from("calendar_sources").update({
      last_sync_error: message,
    }).eq("id", source.id);
    if (updateError) console.error("Could not save calendar sync status for source", source.id);
    console.error("Calendar feed sync failed for source", source.id, message);
    return { id: source.id, ok: false, error: message };
  }
}

async function mapLimit<T, R>(items: T[], limit: number, callback: (item: T) => Promise<R>) {
  const results: R[] = [];
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await callback(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceKey) {
    return jsonResponse({ error: "Calendar synchronization is not configured." }, 500);
  }

  const authorization = request.headers.get("authorization") || "";
  const apiKey = request.headers.get("apikey") || "";
  const serviceRequest = apiKey === serviceKey || authorization === `Bearer ${serviceKey}`;
  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let userId: string | null = null;
  if (!serviceRequest) {
    if (!authorization.startsWith("Bearer ")) return jsonResponse({ error: "Sign in as the listing host." }, 401);
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const accessToken = authorization.slice("Bearer ".length);
    const { data, error } = await userClient.auth.getUser(accessToken);
    if (error || !data.user) return jsonResponse({ error: "Your session is invalid or expired." }, 401);
    userId = data.user.id;
  }

  let payload: { mode?: string; sourceId?: string };
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400);
  }

  let sources: CalendarSource[] = [];
  if (serviceRequest && payload.mode === "scheduled" && !payload.sourceId) {
    const { data, error } = await admin.rpc("claim_calendar_sources", { p_limit: 300 });
    if (error) {
      console.error("Could not claim due calendar sources.");
      return jsonResponse({ error: "Due calendar sources could not be loaded." }, 500);
    }
    sources = data || [];
  } else {
    if (!payload.sourceId || !UUID_PATTERN.test(payload.sourceId)) {
      return jsonResponse({ error: "A valid calendar source ID is required." }, 400);
    }
    const { data: source, error } = await admin
      .from("calendar_sources")
      .select("id,listing_id,feed_url,etag,last_modified")
      .eq("id", payload.sourceId)
      .eq("active", true)
      .maybeSingle();
    if (error || !source) return jsonResponse({ error: "Active calendar source not found." }, 404);

    if (userId) {
      const { data: listing, error: listingError } = await admin
        .from("listings")
        .select("host_id")
        .eq("id", source.listing_id)
        .maybeSingle();
      if (listingError || listing?.host_id !== userId) {
        return jsonResponse({ error: "Only the listing host can synchronize this calendar." }, 403);
      }
    } else if (!serviceRequest) {
      return jsonResponse({ error: "Not authorized." }, 403);
    }
    sources = [source];
  }

  const results = await mapLimit(sources, 30, (source) => synchronizeSource(admin, source));
  return jsonResponse({
    processed: results.length,
    failed: results.filter((result) => !result.ok).length,
    results: serviceRequest ? results : results.map(({ id, ...result }) => result),
  });
});
