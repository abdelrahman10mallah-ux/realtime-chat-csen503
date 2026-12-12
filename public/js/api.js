/**
 * public/js/api.js
 * ------------------------------------------------------------------
 * Small wrapper around fetch() for the REST API (HTTP + JSON).
 * Used for login/registration, user list, conversation list and groups.
 */
(function () {
  'use strict';

  class ApiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }

  const Api = {
    token: null,

    async request(method, path, body) {
      const headers = { 'Content-Type': 'application/json' };
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      let res;
      try {
        res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      } catch (e) {
        throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check the Wi-Fi connection.');
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, data.error || 'ERROR', data.message || `HTTP ${res.status}`);
      return data;
    },

    register: (username, password) => Api.request('POST', '/register', { username, password }),
    login: (username, password) => Api.request('POST', '/login', { username, password }),
    logout: () => Api.request('POST', '/logout'),
    me: () => Api.request('GET', '/me'),
    users: () => Api.request('GET', '/users'),
    conversations: () => Api.request('GET', '/conversations'),
    createGroup: (name, members) => Api.request('POST', '/groups', { name, members }),
  };

  window.Api = Api;
  window.ApiError = ApiError;
})();
