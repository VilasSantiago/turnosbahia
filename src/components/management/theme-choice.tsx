"use client";

import {createContext,useState,type ReactNode} from "react";

type Choice="light"|"dark";
export const ThemeChoice=createContext<{theme?:Choice;choose:(value:Choice)=>void}|null>(null);

// La elección dura la navegación actual, sin cookies ni almacenamiento del navegador.
export function ThemeProvider({children}:{children:ReactNode}){
  const [theme,choose]=useState<Choice>();
  return <ThemeChoice.Provider value={{theme,choose}}>{children}</ThemeChoice.Provider>;
}
