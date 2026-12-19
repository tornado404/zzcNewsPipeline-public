// DSH exchanges its login URL for a cookie before serving the home page.
if (location.pathname === "/" && location.hash === "#zzc-news")
  location.replace("/news/");
