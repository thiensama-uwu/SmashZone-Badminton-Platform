import { useState, useEffect, useCallback } from "react";
import { tokenStore } from "../api/client";
import { authApi } from "../api/auth";
import { usersApi } from "../api/index";
import { clearCache } from "../hooks/useApi";

import { AuthContext } from "./context-values";

function parseJwt(token) {
  try {
    return JSON.parse(
      atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadProfile = useCallback(async () => {
    const token = tokenStore.getAccess();
    if (!token) {
      setLoading(false);
      return;
    }
    const payload = parseJwt(token);
    if (!payload) {
      tokenStore.clear();
      setLoading(false);
      return;
    }
    try {
      const profile = await usersApi.getProfile();
      setUser({ ...parseJwt(tokenStore.getAccess()), ...profile });
    } catch (error) {
      if (error.status === 401 || error.status === 404) tokenStore.clear();
      else if (payload.exp * 1000 > Date.now()) setUser(payload);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const login = async (identifier, password) => {
    clearCache();
    const data = await authApi.login(identifier, password);
    const payload = parseJwt(data.accessToken);
    const profile = await usersApi.getProfile().catch((error) => {
      if (error.status === 401) throw error;
      return {};
    });
    const mergedUser = { ...payload, ...profile };
    setUser(mergedUser);
    return { ...data, user: mergedUser };
  };

  const googleLogin = async (idToken) => {
    clearCache();
    const data = await authApi.googleAuth(idToken);
    const payload = parseJwt(data.accessToken);
    const profile = await usersApi.getProfile();
    const mergedUser = { ...payload, ...profile };
    setUser(mergedUser);
    return { ...data, user: mergedUser };
  };

  const logout = async () => {
    try {
      await authApi.logout();
    } finally {
      clearCache();
      setUser(null);
    }
  };

  const updateUser = (updates) => setUser((prev) => ({ ...prev, ...updates }));

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        login,
        googleLogin,
        logout,
        updateUser,
        isAuthenticated: !!user,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
