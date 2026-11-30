import { App as AntApp, ConfigProvider, theme } from "antd";
import { useLayoutEffect, useState } from "react";
import { PanelsTopLeft, MessagesSquare } from "lucide-react";
import { Dashboard } from "./dashboard/Dashboard";
import { ChatPage } from "./chat/ChatPage";

const themeKey = "energy-assistant:theme";

export default function App() {
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem(themeKey) === "dark";
    } catch {
      return false;
    }
  });

  const [mode, setMode] = useState<"chat" | "dashboard">("chat");
  const [dashboardVisited, setDashboardVisited] = useState(false);
  const primary = dark ? "#7dd3ba" : "#176b58";
  const primaryTint = dark ? "#283d33" : "#e8f1e9";
  const secondaryText = dark ? "#abbcb0" : "#52635a";
  const actionText = dark ? "#12241d" : "#FFFFFF";
  const background = dark ? "#161d19" : "#fafbf7";
  const colorScheme = dark ? "dark" : "light";

  useLayoutEffect(() => {
    const rootStyle = document.documentElement.style;
    rootStyle.backgroundColor = background;
    rootStyle.colorScheme = colorScheme;
    return () => {
      rootStyle.removeProperty("background-color");
      rootStyle.removeProperty("color-scheme");
    };
  }, [background, colorScheme]);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    try {
      localStorage.setItem(themeKey, next ? "dark" : "light");
    } catch {
      // Theme switching remains available when browser storage is blocked.
    }
  }

  return (
    <ConfigProvider wave={{ disabled: true }} theme={{
      algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
      token: {
        borderRadius: 10,
        fontFamily: '"Manrope Variable", system-ui, sans-serif',
        colorPrimary: primary,
        colorPrimaryBg: primaryTint,
        colorLink: primary,
        colorBgLayout: background,
        colorBgContainer: dark ? "#1f2a24" : "#fffefa",
        colorBgElevated: dark ? "#283d33" : "#fffefa",
        colorText: dark ? "#e7efe8" : "#25372d",
        colorTextSecondary: secondaryText,
        colorTextDescription: secondaryText,
        colorTextPlaceholder: secondaryText,
        colorSuccess: dark ? "#9dd6ad" : "#256541",
        colorSuccessBg: dark ? "#23382b" : "#e7f3e7",
        colorInfo: dark ? "#a6c4e6" : "#345d86",
        colorInfoBg: dark ? "#263849" : "#e9eff6",
        colorError: dark ? "#f4a29a" : "#a33e30",
        colorErrorBg: dark ? "#422f2c" : "#f8ebe6",
        colorWarning: dark ? "#efd09a" : "#905426",
        colorBorder: dark ? "#506257" : "#cbd6ca",
        colorBorderSecondary: dark ? "#283d33" : "#dce4da",
      },
      components: {
        Button: {
          primaryColor: actionText,
          colorPrimaryHover: dark ? primary : "#145743",
          dangerColor: actionText,
          defaultShadow: "none",
          primaryShadow: "none",
          dangerShadow: "none",
        },
        Menu: {
          itemSelectedBg: primaryTint,
        },
      },
    }}>
      <AntApp>
        <div className="workspace">
          <nav className="workspace-nav" aria-label="Workspace views">
            <button type="button" aria-pressed={mode === "chat"} onClick={() => setMode("chat")}><MessagesSquare size={16} /> Chat</button>
            <button type="button" aria-pressed={mode === "dashboard"} onClick={() => { setDashboardVisited(true); setMode("dashboard"); }}><PanelsTopLeft size={16} /> Dashboard</button>
          </nav>
          <div className="workspace-chat" hidden={mode !== "chat"}>
            <ChatPage dark={dark} onToggleTheme={toggleTheme} visible={mode === "chat"} />
          </div>
          {dashboardVisited && (
            <div className="workspace-dashboard" hidden={mode !== "dashboard"}>
              <Dashboard dark={dark} />
            </div>
          )}
        </div>
      </AntApp>
    </ConfigProvider>
  );
}
