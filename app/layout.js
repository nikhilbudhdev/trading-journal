import { Archivo } from "next/font/google";
import "./globals.css";

// One family, two voices: normal width for reading, condensed heavy for figures and headings.
const archivo = Archivo({
  variable: "--font-archivo",
  subsets: ["latin"],
  axes: ["wdth"],
  display: "swap",
});

export const metadata = {
  title: "Otherside Capital · Trading Journal",
  description: "Options trading journal",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: "try{document.documentElement.dataset.theme=localStorage.getItem('theme')||'light'}catch(e){document.documentElement.dataset.theme='light'}" }} />
      </head>
      <body className={`${archivo.variable} antialiased`} style={{ isolation: "isolate" }}>
        {children}
      </body>
    </html>
  );
}
