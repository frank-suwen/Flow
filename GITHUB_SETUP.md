# Push Flow to GitHub

Your project already has a local Git repo and an initial commit. Follow these steps to put it on GitHub.

## 1. Create a new repository on GitHub

1. Open **https://github.com/new**
2. **Repository name:** `Flow` (or e.g. `flow-rss-reader`)
3. **Description (optional):** e.g. `Zero-cost personal RSS reader PWA`
4. Choose **Public**
5. **Do not** add a README, .gitignore, or license (this project already has them)
6. Click **Create repository**

## 2. Connect and push from your machine

In a terminal, from the project folder (`Flow`), run (replace `YOUR_USERNAME` with your GitHub username):

```bash
cd /Users/frank_wang/Downloads/projects/Flow

git remote add origin https://github.com/YOUR_USERNAME/Flow.git
git branch -M main
git push -u origin main
```

If you use SSH instead of HTTPS:

```bash
git remote add origin git@github.com:YOUR_USERNAME/Flow.git
git branch -M main
git push -u origin main
```

After this, your code will be on GitHub and future pushes are:

```bash
git add .
git commit -m "Your message"
git push
```
