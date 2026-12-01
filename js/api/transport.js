// Transport = hur en förfrågan når StreamBIM. Adaptern (streambim.js) bryr sig bara om request(), projectId() och email().
// liveTransport använder StreamBIM.API.makeApiRequest, som skickar förfrågan med användarens inloggning i StreamBIM.

export const errText = (e) =>
  e == null ? 'okänt fel'
    : typeof e === 'string' ? e
      : e.message ?? (e.detail ? `${e.code ?? 'fel'}: ${typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail)}` : e.code ?? JSON.stringify(e));

export function liveTransport(API) {
  return {
    mode: 'live',
    async request({ url, method = 'GET', body, contentType }) {
      const opts = { url, method, accept: 'application/vnd.api+json' };
      if (body !== undefined) { opts.body = body; opts.contentType = contentType ?? 'application/vnd.api+json'; }
      let txt;
      try { txt = await API.makeApiRequest(opts); } catch (e) { throw new Error(errText(e)); }
      if (txt == null || txt === '') return null;
      if (typeof txt === 'object') return txt;
      try { return JSON.parse(txt); } catch { throw new Error(`Svaret är inte JSON: ${String(txt).slice(0, 200)}`); }
    },
    projectId: async () => String(await API.getProjectId()),
    email: async () => String(await API.getUserEmail()),
  };
}
