import type { Metadata } from "next";
import "./globals.css";
import ProfileSwitcher from "@/components/ProfileSwitcher";

export const metadata: Metadata = {
  title: "Facilitta Telemedicina",
  description: "Plataforma de teleconsultas da Facilitta Saúde",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="pt-BR" className="h-full antialiased">
      <body className="min-h-full flex flex-col font-sans">{children}<ProfileSwitcher /></body>
    </html>
  );
}
