"use client";
import { createContext, useContext } from "react";

/** Чи цей екран зараз перед очима. Сховані екрани (Screens.tsx) лишаються як були, але не опитують сервер */
export const ActiveCtx = createContext(true);
export const useActive = () => useContext(ActiveCtx);
