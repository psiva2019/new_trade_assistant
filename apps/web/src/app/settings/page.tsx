"use client";

import { useEffect } from "react";
import { useAuth } from "@/context/AuthContext";

export default function Settings() {
  const { user } = useAuth();

  useEffect(() => {
    if (!user) {
      window.location.assign("/login");
    } else {
      window.location.assign("/dashboard");
    }
  }, [user]);

  return null;
}
