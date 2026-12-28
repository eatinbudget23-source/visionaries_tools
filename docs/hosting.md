# Hosting the dashboard on Hostinger

The dashboard is built with **React and Vite**. The result is plain files, so it needs **static hosting only**. It needs no Node.js server, no database and no PHP. Any Hostinger plan that lets you add a subdomain can host it. The backend runs on Supabase.

No environment variables are needed on Hostinger. The Supabase address and publishable key are built into the files. Both are public by design. Secret keys live only in Supabase.

## Steps

1. In hPanel, open **Websites**, choose the site, then **Domains**, **Subdomains**. Create `studio`. Note the folder it shows, usually `public_html/studio`.
2. If the domain uses Hostinger's nameservers, the DNS record is created for you. If DNS is managed elsewhere, such as Cloudflare, add this record there:

   | Type | Name | Value |
   |---|---|---|
   | A | `studio` | The server IP shown in hPanel under Plan details |

3. Open **Security**, **SSL** and install the free certificate for the subdomain.
4. Open **File Manager** and go to the subdomain's folder. Delete the default page if there is one. Upload `visionaries-ai-studio-dashboard.zip` and extract it there, so that `index.html` sits directly in the folder. Turn on hidden files and check that `.htaccess` is there too.
5. Allow the new address in the backend. In Supabase, open Edge Functions, Secrets, and set `DASHBOARD_ORIGIN` to the full address, for example `https://studio.example.com`. Separate several addresses with commas.
6. In Supabase, open Authentication, URL Configuration, and set the Site URL to the same address.
7. Open the address and sign in.

If you see "The studio server cannot be reached", step 5 is missing or has a typing mistake. It must match the address exactly, with `https://` and without a slash at the end.

If the main domain runs WordPress, the subdomain needs its own folder. Do not extract the ZIP into the WordPress folder.

## Inside WordPress instead

Upload `visionaries-ai-studio.zip` under Plugins, Add New, Upload Plugin. "AI Studio" then appears in the admin menu. It has its own sign-in. Step 5 above applies here too, with the WordPress site's address.

The dashboard then shares its address with that WordPress site, so a harmful plugin there could reach a signed-in dashboard. Keep its plugins few and up to date. A separate subdomain is safer once you have outside clients.

## Updating

Run `npm run release`, then upload and extract the new ZIP over the old files.

## Another Supabase project

Set `VITE_SUPABASE_URL`, `VITE_SUPABASE_KEY` and `VITE_FUNCTION_REGION`, the region of its database, before `npm run release`. Use this to keep test and production apart.
