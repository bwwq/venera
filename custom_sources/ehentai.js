class Ehentai extends ComicSource {
    // Note: The fields which are marked as [Optional] should be removed if not used

    // name of the source
    name = "ehentai"

    // unique id of the source
    key = "ehentai"

    version = "1.2.0"

    minAppVersion = "1.5.3"

    // update url
    url = "https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/ehentai.js"

    /**
     * cached api key
     * @type {string | null}
     */
    apiKey = null

    /**
     * cached uid key
     * @type {string | null}
     */
    uid = null

    _runtimeCache = {
        thumbs: new Map(),
        keys: new Map(),
        inFlight: new Map(),
        badHosts: new Map(),
        lastApiAt: 0,
    }

    _extractHost(url) {
        if (typeof url !== 'string') return null
        let m = /^https?:\/\/([^\/]+)/i.exec(url)
        return m ? m[1].toLowerCase() : null
    }

    _markBadHost(url) {
        let host = this._extractHost(url)
        if (!host) return
        // Only track dynamic H@H/image hosts, never blacklist main site domains
        if (host === 'e-hentai.org' || host === 'exhentai.org') return
        this._cacheSet(this._runtimeCache.badHosts, host, true, 120)
    }

    _isBadHost(url) {
        let host = this._extractHost(url)
        if (!host) return false
        return this._cacheGet(this._runtimeCache.badHosts, host, 10 * 60 * 1000) === true
    }

    _sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms))
    }

    _backoffMs(attempt, base = 1500, cap = 15000) {
        let exp = Math.min(cap, base * Math.pow(2, Math.max(0, attempt)))
        let jitter = Math.floor(Math.random() * 600)
        return exp + jitter
    }

    _isTransientStatus(status) {
        return status == null || status === 408 || status === 429 || status >= 500
    }

    _cacheGet(map, key, ttlMs = 10 * 60 * 1000) {
        let entry = map.get(key)
        if (!entry) return null
        if (Date.now() - entry.ts > ttlMs) {
            map.delete(key)
            return null
        }
        return entry.value
    }

    _cacheSet(map, key, value, maxEntries = 80) {
        if (map.size >= maxEntries) {
            let oldestKey = map.keys().next().value
            if (oldestKey !== undefined) {
                map.delete(oldestKey)
            }
        }
        map.set(key, { value: value, ts: Date.now() })
    }

    async _singleFlight(key, fn) {
        let existing = this._runtimeCache.inFlight.get(key)
        if (existing) {
            return await existing
        }
        let promise = (async () => {
            try {
                return await fn()
            } finally {
                this._runtimeCache.inFlight.delete(key)
            }
        })()
        this._runtimeCache.inFlight.set(key, promise)
        return await promise
    }

    async _throttleApi(minIntervalMs = 350) {
        let now = Date.now()
        let nextAllowed = Math.max(now, this._runtimeCache.lastApiAt + minIntervalMs)
        this._runtimeCache.lastApiAt = nextAllowed
        let wait = nextAllowed - now
        if (wait > 0) {
            await this._sleep(wait)
        }
    }

    async _getWithRetry(url, headers = {}, maxAttempts = 4) {
        let lastErr = null
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            try {
                let res = await Network.get(url, headers)
                if (res && !res.error && res.status === 200) {
                    return res
                }
                let status = res?.status
                let errMsg = res?.error || `Invalid status code: ${status}`
                lastErr = errMsg
                if (!this._isTransientStatus(status) || attempt === maxAttempts - 1) {
                    throw errMsg
                }
            } catch (e) {
                lastErr = e
                if (attempt === maxAttempts - 1) {
                    throw e
                }
            }
            await this._sleep(this._backoffMs(attempt, 1200, 10000))
        }
        throw lastErr || "Network request failed"
    }

    async _postApiWithRetry(payload, maxAttempts = 5) {
        let lastErr = null
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            await this._throttleApi(350)
            try {
                let res = await Network.post(this.apiUrl, {
                    'Content-Type': 'application/json',
                }, payload)
                if (res?.error) {
                    throw res.error
                }
                if (res?.status !== 200) {
                    let status = res?.status
                    let errMsg = `API status ${status}`
                    if (!this._isTransientStatus(status)) {
                        throw errMsg
                    }
                    lastErr = errMsg
                } else {
                    let json = JSON.parse(res.body)
                    if (json && json.error) {
                        throw `API error: ${json.error}`
                    }
                    return json
                }
            } catch (e) {
                let msg = String(e)
                if (msg.includes("API error:") && !msg.includes("500") && !msg.includes("temporarily")) {
                    throw e
                }
                lastErr = e
                if (attempt === maxAttempts - 1) {
                    throw e
                }
            }
            await this._sleep(this._backoffMs(attempt, 1500, 12000))
        }
        throw lastErr || "API request failed"
    }

    /**
     * @param url
     * @returns {{id: string, token: string}}
     */
    parseUrl(url) {
        let segments = url.split("/")
        let id = segments[4]
        let token = segments[5]
        return {
            id: id,
            token: token
        }
    }

    async checkEHEvent() {
        if (!this.isLogged) {
            return;
        }
        if (!this.loadSetting("ehevent")) {
            return;
        }
        const lastEvent = this.loadData("lastEventTime");
        const newTime = new Date().toISOString().split("T")[0];
        if (lastEvent == newTime) {
            return;
        }
        const res = await Network.get("https://e-hentai.org/news.php", {});
        if (res.status !== 200) {
            return;
        }
        this.saveData("lastEventTime", newTime);
        const document = new HtmlDocument(res.body);
        const eventPane = document.getElementById("eventpane");
        if (eventPane == null) {
            return;
        }
        const dawnInfo = eventPane.querySelector("div > p:nth-child(2)");
        if (dawnInfo == null) {
            return;
        }
        UI.showMessage(dawnInfo.text);
    }

    // [Optional] account related
    account = {

        /**
         * [Optional] login with webview
         */
        loginWithWebview: {
            url: "https://forums.e-hentai.org/index.php?act=Login&CODE=00",
            /**
             * check login status
             * @param url {string} - current url
             * @param title {string} - current title
             * @returns {boolean} - return true if login success
             */
            checkStatus: (url, title) => {
                return title === "E-Hentai Forums";
            },
            onLoginSuccess: async () => {
                let cookies = await Network.getCookies("https://forums.e-hentai.org")
                cookies.forEach((cookie) => {
                    cookie.domain = ".exhentai.org"
                })
                Network.setCookies("https://exhentai.org", cookies)
            },
        },

        loginWithCookies: {
            fields: [
                "ipb_member_id",
                "ipb_pass_hash",
                "igneous",
                "star",
            ],
            /**
             * Validate cookies, return false if cookies are invalid.
             *
             * Use `Network.setCookies` to set cookies before validate.
             * @param values {string[]} - same order as `fields`
             * @returns {Promise<boolean>}
             */
            validate: async (values) => {
                if (values.length !== 4) {
                    return false
                }
                if (values[0].length === 0 || values[1].length === 0) {
                    return false
                }
                let cookies = []
                for (let i = 0; i < values.length; i++) {
                    cookies.push(new Cookie({
                        name: this.account.loginWithCookies.fields[i],
                        value: values[i],
                        domain: ".e-hentai.org"
                    }))
                    cookies.push(new Cookie({
                        name: this.account.loginWithCookies.fields[i],
                        value: values[i],
                        domain: ".exhentai.org"
                    }))
                }
                Network.deleteCookies('https://e-hentai.org')
                Network.setCookies('https://e-hentai.org', cookies)
                let res = await Network.get(
                    "https://forums.e-hentai.org/",
                    {
                        "referer": "https://forums.e-hentai.org/index.php?",
                        "accept":
                            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
                        "accept-encoding": "gzip, deflate, br",
                        "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7"
                    });
                if (res.status !== 200) {
                    return false
                }
                let document = new HtmlDocument(res.body)
                let name = document.querySelector("div#userlinks > p.home > b > a");
                document.dispose()
                return name != null
            }
        },

        /**
         * logout function, clear account related data
         */
        logout: () => {
            Network.deleteCookies("https://e-hentai.org");
            Network.deleteCookies("https://forums.e-hentai.org");
            Network.deleteCookies("https://exhentai.org");
        },

        // {string?} - register url
        registerWebsite: null
    }

    get baseUrl() {
        return 'https://' + this.loadSetting("domain");
    }

    get apiUrl() {
        return this.baseUrl.includes("exhentai") ? "https://exhentai.org/api.php" : "https://api.e-hentai.org/api.php"
    }

    getStarsFromPosition(position) {
        let i = 0;
        while (position[i] !== ";") {
            i++;
            if (i === position.length) {
                break;
            }
        }
        switch (position.substring(0, i)) {
            case "background-position:0px -1px":
                return 5;
            case "background-position:0px -21px":
                return 4.5;
            case "background-position:-16px -1px":
                return 4;
            case "background-position:-16px -21px":
                return 3.5;
            case "background-position:-32px -1px":
                return 3;
            case "background-position:-32px -21px":
                return 2.5;
            case "background-position:-48px -1px":
                return 2;
            case "background-position:-48px -21px":
                return 1.5;
            case "background-position:-64px -1px":
                return 1;
            case "background-position:-64px -21px":
                return 0.5;
        }
        return 0.5;
    }

    async onLoadFailed() {
        let cookies = await Network.getCookies('https://e-hentai.org')
        cookies.forEach((c) => {
            c.domain = '.exhentai.org'
        })
        cookies.filter((item) => item.name !== 'igneous')
        Network.deleteCookies('https://exhentai.org')
        Network.setCookies('https://exhentai.org', cookies)
        throw `You may not have permission to access this page. Please check your network or try to login again.`
    }

    /**
     *
     * @param url {string}
     * @param isLeaderBoard {boolean}
     * @returns {Promise<{comics: Comic[], next: string?}>}
     */
    async getGalleries(url, isLeaderBoard) {
        try {
            this.checkEHEvent();
        } catch (_) {}
        let t = isLeaderBoard ? 1 : 0;
        let res
        try {
            res = await Network.get(url, {});
        }
        catch (e) {
            if(e.toString().toLowerCase().includes("redirect")) {
                await this.onLoadFailed()
            }
            throw e
        }
        if (res.status !== 200) {
            throw `Invalid status code: ${res.status}`
        }
        if(res.body.trim().length === 0) {
            await this.onLoadFailed()
        }
        if(res.body[0] !== '<') {
            if(res.body.includes("IP")) {
                throw "Your IP address has been banned"
            }
            throw "Failed to load page"
        }
        let document = new HtmlDocument(res.body);
        let galleries = [];

        // compact mode
        for (let item of document.querySelectorAll("table.itg.gltc > tbody > tr")) {
            try {
                let type = item.children[0 + t].children[0].text;
                let time = item.children[1 + t].children[2].children[0].text;
                let stars = this.getStarsFromPosition(item.children[1 + t].children[2].children[1].attributes["style"])
                let cover = item.children[1 + t].children[1].children[0].children[0].attributes["src"];
                if (cover[0] === 'd') {
                    cover = item.children[1 + t].children[1].children[0].children[0].attributes["data-src"];
                }
                let title = item.children[2 + t].children[0].children[0].text;
                let link = item.children[2 + t].children[0].attributes["href"];
                let uploader = "";
                let pages = 0;
                try {
                    if (url.includes("/favorites.php")) {
                        pages = Number(item.children[1 + t].children[1].children[1].children[1].children[1].text.match(/\d+/)[0]);
                    } else {
                        pages = Number(item.children[3 + t].children[1].text.match(/\d+/)[0]);
                        uploader = item.children[3 + t].children[0].children[0].text;
                    }
                } catch(e) {}
                let tags = [];
                let language = null
                for (let node of item.children[2 + t].children[0].children[1].children) {
                    let tag = node.attributes["title"]
                    if (tag.startsWith("language:")) {
                        let l = tag.split(":")[1].trim()
                        language = l === 'translated' ? language : l
                        continue
                    }
                    tags.push(tag)
                }
                galleries.push(new Comic({
                    id: link,
                    title: title,
                    subTitle: uploader,
                    cover: cover,
                    tags: tags,
                    description: time,
                    stars: stars,
                    maxPage: pages,
                    language: language
                }));
            } catch(e) {
            }
        }

        // Thumbnail mode
        for (let item of document.querySelectorAll("div.gl1t")) {
            try {
                let title = item.querySelector("a")?.text ?? "Unknown";
                let type =
                    item.querySelector("div.gl5t > div > div.cs")?.text ?? "Unknown";
                let time = item.querySelectorAll("div.gl5t > div > div").find((element) => !isNaN(Date.parse(element.text)))?.text;
                let coverPath = item.querySelector("img")?.attributes["src"] ?? "";
                let stars = this.getStarsFromPosition(item.querySelector("div.gl5t > div > div.ir")?.attributes["style"] ?? "");
                let link = item.querySelector("a")?.attributes["href"] ?? "";
                let pages = Number(item.querySelectorAll("div.gl5t > div > div").find((element) => element.text.includes("page"))?.text.match(/\d+/)[0] ?? "0");
                galleries.push(new Comic({
                    id: link,
                    title: title,
                    cover: coverPath,
                    description: time,
                    stars: stars,
                    maxPage: pages,
                }));
            } catch (e) {
                //忽视
            }
        }

        // Extended mode
        for (let item of document.querySelectorAll("table.itg.glte > tbody > tr")) {
            try {
                let title = item.querySelector("td.gl2e > div > a > div > div.glink")?.text ?? "Unknown";
                let type = item.querySelector("td.gl2e > div > div.gl3e > div.cn")?.text ?? "Unknown";
                let time = item.querySelectorAll("td.gl2e > div > div.gl3e > div").find((element) => !isNaN(Date.parse(element.text)))?.text ?? "Unknown";
                let uploader = item.querySelector("td.gl2e > div > div.gl3e > div > a")?.text ?? "Unknown";
                let coverPath = item.querySelector("td.gl1e > div > a > img")?.attributes["src"] ?? "";
                let stars = this.getStarsFromPosition(item.querySelector("td.gl2e > div > div.gl3e > div.ir")?.attributes["style"] ?? "");
                let link = item.querySelector("td.gl1e > div > a")?.attributes["href"] ?? "";
                let tags = item.querySelectorAll('div.gt, div.gtl').map((e) => e.attributes["title"] ?? "");
                let pages = Number(item.querySelectorAll("td.gl2e > div > div.gl3e > div").find((element) => element.text.includes("page"))?.text.match(/\d+/)[0] ?? "");
                let language = tags.find((e) => e.startsWith("language:") && !e.includes('translated'))?.split(":")[1].trim() ?? null;
                galleries.push(new Comic({
                    id: link,
                    title: title,
                    subTitle: uploader,
                    cover: coverPath,
                    tags: tags,
                    description: time,
                    stars: stars,
                    maxPage: pages,
                    language: language
                }))
            } catch (e) {
                //忽视
            }
        }

        // minimal mode
        for (let item of document.querySelectorAll("table.itg.gltm > tbody > tr")) {
            try {
                let title = item.querySelector("td.gl3m > a > div.glink")?.text ?? "Unknown";
                let type = item.querySelector("td.gl1m > div.cs")?.text ?? "Unknown";
                let time = item.querySelectorAll("td.gl2m > div").find((element) => !isNaN(Date.parse(element.text)))?.text ?? "Unknown";
                let uploader = item.querySelector("td.gl5m > div > a")?.text ?? "Unknown";
                let coverPath = item.querySelector("td.gl2m > div > div > img")?.attributes["src"];
                if (coverPath[0] === 'd') {
                    coverPath = item.querySelector("td.gl2m > div > div > img")?.attributes["data-src"];
                }
                let stars = this.getStarsFromPosition(item.querySelector("td.gl4m > div.ir")?.attributes["style"] ?? "");
                let link = item.querySelector("td.gl3m > a")?.attributes["href"] ?? "";
                galleries.push(new Comic({
                    id: link,
                    title: title,
                    subTitle: uploader,
                    cover: coverPath,
                    description: time,
                    stars: stars,
                }))
            } catch (e) {
                //忽视
            }
        }

        let nextButton = document.querySelector("a#dnext");
        let next = nextButton?.attributes["href"]

        return {
            comics: galleries,
            next: next
        }
    }

    // explore page list
    explore = [
        {
            // title of the page.
            // title is used to identify the page, it should be unique
            title: "eh latest",

            /// multiPartPage or multiPageComicList or mixed
            type: "multiPageComicList",

            loadNext: (next) => {
                return this.getGalleries(next ?? this.baseUrl, false);
            }
        },
        {
            // title of the page.
            // title is used to identify the page, it should be unique
            title: "eh popular",

            /// multiPartPage or multiPageComicList or mixed
            type: "multiPageComicList",

            loadNext: (next) => {
                return this.getGalleries(next ?? `${this.baseUrl}/popular`, false);
            }
        },
        {
            // title of the page.
            // title is used to identify the page, it should be unique
            title: "eh watched",

            /// multiPartPage or multiPageComicList or mixed
            type: "multiPageComicList",

            loadNext: async (next) => {
                if (!this.isLogged) {
                    UI.showMessage("Need login first");
                    return {
                        comics: [],
                        next: null
                    };
                }
                return this.getGalleries(next ?? `${this.baseUrl}/watched`, false);
            }
        },
    ]

    // categories
    category = {
        /// title of the category page, used to identify the page, it should be unique
        title: "ehentai",
        parts: [],
        // enable ranking page
        enableRankingPage: true,
    }

    /// category comic loading related
    categoryComics = {
        ranking: {
            // For a single option, use `-` to separate the value and text, left for value, right for text
            options: [
                "15-yesterday",
                "13-month",
                "12-year",
                "11-all"
            ],
            /**
             * load ranking comics
             * @param option {string} - option from optionList
             * @param page {number} - page number
             * @returns {Promise<{comics: Comic[], maxPage: number}>}
             */
            load: async (option, page) => {
                let res = await this.getGalleries(`https://e-hentai.org/toplist.php?tl=${option}&p=${page-1}`, true);
                let comics = res.comics
                if(this.loadSetting('domain') === 'exhentai.org') {
                    comics.forEach((e) => {
                        e.id = e.id.replace('e-hentai', 'exhentai')
                    })
                }
                return {
                    comics: comics,
                    maxPage: 200,
                }
            }
        }
    }

    /// search related
    search = {
        /**
         * load search result with next page token
         * @param keyword {string}
         * @param options {(string)[]} - options from optionList
         * @param next {string | null}
         * @returns {Promise<{comics: Comic[], maxPage: number}>}
         */
        loadNext: async (keyword, options, next) => {
            let category = JSON.parse(options[0]);
            let stars = options[1];
            let language = options[2];
            let fcats = 1023
            if (!Array.isArray(category)) {
                category = [category];
            }
            for(let c of category) {
                fcats -= 1 << Number(c)
            }
            if(language && !keyword.includes("language:")) {
                keyword += ` language:${language}`
            }
            let url = `${this.baseUrl}/?f_search=${encodeURIComponent(keyword)}`
            if(fcats) {
                url += `&f_cats=${fcats}`
            }
            if(stars) {
                url += `&f_srdd=${stars}`
            }
            return this.getGalleries(next ?? url, false);
        },

        // provide options for search
        optionList: [
            {
                // type: select, multi-select, dropdown
                type: "multi-select",
                // For a single option, use `-` to separate the value and text, left for value, right for text
                options: [
                    "0-Misc",
                    "1-Doujinshi",
                    "2-Manga",
                    "3-Artist CG",
                    "4-Game CG",
                    "5-Image Set",
                    "6-Cosplay",
                    "7-Asian Porn",
                    "8-Non-H",
                    "9-Western",
                ],
                // option label
                label: "Category",
                // default selected options
                default: ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"],
            },
            {
                // type: select, multi-select, dropdown
                // For select, there is only one selected value
                // For multi-select, there are multiple selected values or none. The `load` function will receive a json string which is an array of selected values
                // For dropdown, there is one selected value at most. If no selected value, the `load` function will receive a null
                type: "dropdown",
                // For a single option, use `-` to separate the value and text, left for value, right for text
                options: [
                    "-<none>",
                    "0-0",
                    "1-1",
                    "2-2",
                    "3-3",
                    "4-4",
                    "5-5",
                ],
                // option label
                label: "Min Stars",
            },
            {
                // type: select, multi-select, dropdown
                type: "dropdown",
                // For a single option, use `-` to separate the value and text, left for value, right for text
                options: [
                    "-<none>",
                    "chinese-Chinese",
                    "english-English",
                    "japanese-Japanese",
                ],
                // option label
                label: "Language",
            },
        ],

        // enable tags suggestions
        enableTagsSuggestions: true,
    }

    // favorite related
    favorites = {
        // whether support multi folders
        multiFolder: true,
        singleFolderForSingleComic: true,
        /**
         * add or delete favorite.
         * throw `Login expired` to indicate login expired, App will automatically re-login and re-add/delete favorite
         * @param comicId {string}
         * @param folderId {string}
         * @param isAdding {boolean} - true for add, false for delete
         * @param favoriteId {string?} - [Comic.favoriteId]
         * @returns {Promise<any>} - return any value to indicate success
         */
        addOrDelFavorite: async (comicId, folderId, isAdding, favoriteId) => {
            let parsed = this.parseUrl(comicId)
            let id = parsed.id
            let token = parsed.token
            if(isAdding) {
                let res = await Network.post(
                    `${this.baseUrl}/gallerypopups.php?gid=${id}&t=${token}&act=addfav`,
                    {
                        "Content-Type": "application/x-www-form-urlencoded",
                    },
                    `favcat=${folderId}&favnote=&apply=Add+to+Favorites&update=1`
                );
                if (res.status !== 200 || res.body.length === 0 || res.body[0] !== "<") {
                    throw "Failed to add favorite"
                }
                return "ok"
            } else {
                let res = await Network.post(
                    `${this.baseUrl}/gallerypopups.php?gid=${id}&t=${token}&act=addfav`,
                    {
                        "Content-Type": "application/x-www-form-urlencoded",
                    },
                    `favcat=favdel&favnote=&apply=Apply+Changes&update=1`
                );
                if (res.status !== 200 || res.body.length === 0 || res.body[0] !== "<") {
                    throw "Failed to delete favorite"
                }
                return "ok"
            }
        },
        /**
         * load favorite folders.
         * throw `Login expired` to indicate login expired, App will automatically re-login retry.
         * if comicId is not null, return favorite folders which contains the comic.
         * @param comicId {string?}
         * @returns {Promise<{folders: {[p: string]: string}, favorited: string[]}>} - `folders` is a map of folder id to folder name, `favorited` is a list of folder id which contains the comic
         */
        loadFolders: async (comicId) => {
            try {
                this.checkEHEvent();
            } catch (_) {}
            let res = await Network.get(`${this.baseUrl}/favorites.php`, {});
            if (res.status !== 200) {
                throw `Invalid status code: ${res.status}`
            }
            let document = new HtmlDocument(res.body);
            let folders = new Map();
            folders.set("-1", "All")
            let sum = 0;
            for (let item of document.querySelectorAll("div.fp")) {
                if (item.text === "Show All Favorites") continue;
                let name = item.children[2]?.text ?? `Favorite ${folders.size}`
                let length = item.children[0]?.text;
                if(length) {
                    name += ` (${length})`
                    sum += +length
                }
                folders.set((folders.size-1).toString(), name)
            }
            folders.set("-1", `All (${sum})`)
            document.dispose()
            let favorited = []
            if(comicId) {
                let comic = await this.comic.loadInfo(comicId)
                if(comic.isFavorite) {
                    favorited.push(comic.folder)
                }
            }
            return {
                folders: folders,
                favorited: favorited
            }
        },
        loadNext: async (next, folder) => {
            let url = `${this.baseUrl}/favorites.php`;
            if(folder !== '-1') {
                url += `?favcat=${folder}`
            }
            return this.getGalleries(next ?? url, false);
        }
    }

    /// single comic related
    comic = {
        /**
         * load comic info
         * @param id {string}
         * @returns {Promise<ComicDetails>}
         */
        loadInfo: async (id) => {
            try {
                this.checkEHEvent();
            } catch (_) {}
            let res = await Network.get(id, {
                'cookie': 'nw=1'
            });
            if (res.status !== 200) {
                throw `Invalid status code: ${res.status}`
            }
            if(res.body.trim().length === 0) {
                throw `Exception: empty data\nYou may not have permission to access this page.`
            }
            let document = new HtmlDocument(res.body);

            if (this.isLogged && this.loadSetting("hvevent")) {
                const eventPane = document.getElementById("eventpane");
                if (eventPane != null) {
                    const hvUrl = eventPane.querySelector('div > a')?.attributes['href'];
                    if (hvUrl != null) {
                        UI.showDialog(
                            "HentaiVerse",
                            this.translate("hentaiverse"),
                            [
                                {
                                    text: this.translate("cancel"),
                                    callback: () => {}
                                },
                                {
                                    text: this.translate("fight"),
                                    callback: () => {
                                        UI.launchUrl(hvUrl);
                                    }
                                }
                            ]
                        );
                    }
                }
            }

            let tags = new Map();
            for(let tr of document.querySelectorAll("div#taglist > table > tbody > tr")) {
                tags.set(
                    tr.children[0].text.substring(0, tr.children[0].text.length - 1),
                    tr.children[1].children.map((e) =>
                        e.children[0]
                        .attributes["onclick"]
                        .split(":")[1]
                        .split("'")[0]
                    )
                )
            }

            let maxPage = "1"
            for(let element of document.querySelectorAll("td.gdt2")) {
                if (element.text.includes("page")) {
                    maxPage = element.text.match(/\d+/)[0];
                }
            }

            let isFavorited = true;
            if(document.querySelector("a#favoritelink")?.text === " Add to Favorites") {
                isFavorited = false;
            }
            let folder = null
            if(isFavorited) {
                let position = document
                    .querySelector("div#fav")
                    .children[0]
                    .attributes["style"]
                    .split("background-position:0px -")[1]
                    .split("px;")[0];
                folder = (Number(position-2) / 19).toString()
            }

            let coverPath = document.querySelector("div#gleft > div#gd1 > div").attributes["style"];
            coverPath = RegExp("https?://([-a-zA-Z0-9.]+(/\\S*)?\\.(?:jpg|jpeg|gif|png|webp))").exec(coverPath)[0];

            let uploader = document.getElementById("gdn")?.children[0]?.text

            let stars = Number(document.getElementById("rating_label")?.text?.split(':')?.at(1)?.trim());

            let category = document.querySelector("div.cs").text;
            tags.set("Category", [category])

            if (uploader) {
                tags.set("uploader", [uploader]);
            }
            
            let time = document.querySelector("div#gdd > table > tbody > tr > td.gdt2").text

            let script = document.querySelectorAll("script").find((e) => e.text.includes("var token"));
            let reg = RegExp("var\\s+(\\w+)\\s*=\\s*(.*?);", "g");
            let variables = new Map();
            for(let match of script.text.matchAll(reg)) {
                variables.set(match[1], match[2]);
            }

            let title = document.querySelector("h1#gn").text;
            let subtitle = document.querySelector("h1#gj")?.text;
            if(subtitle != null && subtitle.trim() === "") {
                subtitle = null;
            }
            let comments = this.comic.parseComments(document)

            let comic = new ComicDetails({
                id: id,
                title: title,
                subTitle: subtitle,
                cover: coverPath,
                tags: tags,
                stars: stars,
                maxPage: Number(maxPage),
                isFavorite: isFavorited,
               // uploader: uploader,
                uploadTime: time,
                url: id,
                comments: comments.comments,
            })

            comic.folder = folder
            comic.token = variables.get("token")
            this.apikey = variables.get("apikey")
            if(this.apikey[0] === '"') {
                this.apikey = this.apikey.substring(1, this.apikey.length - 1)
            }
            this.uid = variables.get("apiuid")

            document.dispose()

            return comic;
        },
        /**
         * [Optional] load thumbnails of a comic
         * @param id {string}
         * @param next {string?} - next page token, null for first page
         * @returns {Promise<{thumbnails: string[], next: string?, urls: string[]}>} - `next` is next page token, null for no more
         */
        loadThumbnails: async (id, next, forceRefresh = false) => {
            let cacheKey = `thumb::${id}::${next ?? '0'}`
            if (!forceRefresh) {
                let cached = this._cacheGet(this._runtimeCache.thumbs, cacheKey, 15 * 60 * 1000)
                if (cached) {
                    return cached
                }
            }
            return await this._singleFlight(cacheKey, async () => {
                if (!forceRefresh) {
                    let cached = this._cacheGet(this._runtimeCache.thumbs, cacheKey, 15 * 60 * 1000)
                    if (cached) {
                        return cached
                    }
                }
                let url = id
                if (next != null) {
                    url += `?p=${next}`
                }
                let headers = {
                    'prevent-parallel': 'true',
                    'cookie': 'nw=1'
                }
                if (!forceRefresh) {
                    headers['cache-time'] = 'long'
                }
                let res = await this._getWithRetry(url, headers, 4)
                let document = new HtmlDocument(res.body)
                try {
                    /**
                     * @param e {HtmlElement}
                     */
                    let parseImageUrl = (e) => {
                        let style = e.attributes['style'];
                        let width = Number(style.split('width:')[1].split('px')[0])
                        let height = Number(style.split('height:')[1].split('px')[0])
                        let r = style.split("background:transparent url(")[1]
                        let url = r.split(")")[0]
                        let range = '';
                        if(r.includes('px')) {
                            let position = Number(r.split(') -')[1].split('px')[0])
                            range += `x=${position}-${position + width}`
                        }
                        if (height)  range += `${range ? "&" : ""}y=0-${height}`;
                        if (range)  url += `@${range}`;
                        return url;
                    };
                    let images = document.querySelectorAll("div.gdtm > div").map((e) => {
                        return parseImageUrl(e)
                    });
                    images.push(...document.querySelectorAll("div.gdtl > a > img").map((e) => e.attributes["src"]))
                    if(images.length === 0) {
                        for(let e of document.querySelectorAll("div.gt100 > a > div")
                            .map(e => e.children.length === 0 ? e : e.children[0])) {
                            images.push(parseImageUrl(e))
                        }
                        for(let e of document.querySelectorAll("div.gt200 > a > div")
                            .map(e => e.children.length === 0 ? e : e.children[0])) {
                            images.push(parseImageUrl(e))
                        }
                    }
                    let urls = document.querySelectorAll("table.ptb > tbody > tr > td > a").map((e) => e.attributes["href"])
                    let pageNumbers = urls.map((e) => {
                        let n = Number(e.split("=")[1])
                        if(isNaN(n)) {
                            return 0
                        }
                        return n
                    })
                    let maxPage = pageNumbers.length > 0 ? Math.max(...pageNumbers) : 0
                    let current = 0
                    if(next) {
                        current = Number(next)
                    }
                    current += 1
                    if(current > maxPage) {
                        current = null
                    } else {
                        current = current.toString()
                    }
                    let _urls = document.querySelectorAll("div#gdt a").map((e) => e.attributes["href"])
                    let result = {
                        thumbnails: images,
                        urls: _urls,
                        next: current
                    }
                    if (_urls.length > 0) {
                        this._cacheSet(this._runtimeCache.thumbs, cacheKey, result)
                    }
                    return result
                } finally {
                    document.dispose()
                }
            })
        },

        /**
         * rate a comic
         * @param id
         * @param rating {number} - [0-10] app use 5 stars, 1 rating = 0.5 stars,
         * @returns {Promise<any>}
         */
        starRating: async (id, rating) => {
            let res = await Network.post(this.apiUrl, {
                'Content-Type': 'application/json'
            }, {
                'gid': this.parseUrl(id).id,
                'token': this.parseUrl(id).token,
                'method': 'rategallery',
                'rating': rating,
                'apikey': this.apikey,
                'apiuid': this.uid,
            })
            if(res.status !== 200) {
                throw `Invalid status code: ${res.status}`
            }
            return 'ok'
        },

        getKey: async (url, forceRefresh = false) => {
            let cacheKey = `key::${url}`
            if (!forceRefresh) {
                let cached = this._cacheGet(this._runtimeCache.keys, cacheKey, 8 * 60 * 1000)
                if (cached) {
                    return cached
                }
            }
            return await this._singleFlight(cacheKey, async () => {
                if (!forceRefresh) {
                    let cached = this._cacheGet(this._runtimeCache.keys, cacheKey, 8 * 60 * 1000)
                    if (cached) {
                        return cached
                    }
                }
                let headers = {
                    'prevent-parallel': 'true',
                }
                if (!forceRefresh) {
                    headers['cache-time'] = 'long'
                }
                let res = await this._getWithRetry(url, headers, 4)
                let document = new HtmlDocument(res.body)
                try {
                    let scripts = document.querySelectorAll("script")
                    let script = scripts.find((e) => e.text.includes("showkey"))
                    if (script) {
                        let reg = RegExp("showkey=\"(.*?)\"", "g")
                        let match = reg.exec(script.text)
                        if (match && match[1]) {
                            let val = { 'showkey': match[1] }
                            this._cacheSet(this._runtimeCache.keys, cacheKey, val)
                            return val
                        }
                    }
                    let mpvText = scripts.find((e) => e.text.includes("mpvkey"))?.text
                    if (mpvText) {
                        let mpvkey = mpvText.split(';').find((e) => e.includes("mpvkey")).replaceAll(' ', '').split('=')[1].replaceAll('"', '')
                        let imageList = mpvText.split(';').find((e) => e.includes("imagelist")).replaceAll(' ', '').split('=')[1]
                        let val = {
                            'mpvkey': mpvkey,
                            'imageKeys': JSON.parse(imageList).map((e) => e["k"])
                        }
                        this._cacheSet(this._runtimeCache.keys, cacheKey, val)
                        return val
                    }
                    throw "Failed to get key"
                } finally {
                    document.dispose()
                }
            })
        },
        /**
         * load images of a chapter
         * @param comicId {string}
         * @param epId {string?}
         * @returns {Promise<{images: string[]}>}
         */
        loadEp: async (comicId, epId) => {
            let comic = await this.comic.loadInfo(comicId)
            return {
                images: Array.from({length: comic.maxPage}, (_, i) => i.toString())
            }
        },
        /**
         * [Optional] provide configs for an image loading
         * @param image
         * @param comicId
         * @param epId
         * @param nl
         * @param retryState
         * @returns {{}}
         */
        onImageLoad: async (image, comicId, epId, nl, retryState) => {
            let state = retryState || { attempt: 0, forceRefreshKey: false }
            let page = Number(image)

            let resolveKeyAndPage = async (forceRefresh) => {
                let first = await this.comic.loadThumbnails(comicId, null, forceRefresh)
                if (!first?.urls || first.urls.length === 0) {
                    throw "Empty thumbnail url list"
                }
                let key = await this.comic.getKey(first.urls[0], forceRefresh)
                return { first, key }
            }

            let extractImageUrlFromShowpage = (i3) => {
                if (typeof i3 !== 'string' || i3.length === 0) {
                    throw "Invalid showpage response: missing i3"
                }
                let m = /<img[^>]+src="([^"]+)"/i.exec(i3)
                if (m && m[1]) {
                    return m[1]
                }
                let start = i3.indexOf('src="')
                if (start !== -1) {
                    let end = i3.indexOf('"', start + 5)
                    if (end !== -1) {
                        return i3.substring(start + 5, end)
                    }
                }
                throw "Failed to parse image url from showpage"
            }

            let getImageFromPageHtml = async (pageUrl, activeNl) => {
                let targetUrl = pageUrl
                if (activeNl) {
                    targetUrl += (targetUrl.includes('?') ? '&' : '?') + `nl=${encodeURIComponent(activeNl)}`
                }
                let res = await this._getWithRetry(targetUrl, {
                    'cookie': 'nw=1',
                    'referer': comicId,
                }, 4)
                let html = res.body || ""
                let imgMatch = /<img[^>]+id="img"[^>]+src="([^"]+)"/i.exec(html)
                    || /<img[^>]+src="([^"]+)"[^>]+id="img"/i.exec(html)
                if (!imgMatch || !imgMatch[1]) {
                    throw "Failed to parse image url from html page"
                }
                let imgUrl = imgMatch[1].replaceAll('&amp;', '&')
                if (imgUrl.includes('/img/509.gif') || imgUrl.includes('/img/509s.gif')) {
                    throw "Image quota exceeded (509)"
                }
                let nlMatch = /nl\('([^']+)'\)/.exec(html)
                let fullMatch = /href="(https?:\/\/(?:e-|ex)hentai\.org\/fullimg\/[^"]+)"/i.exec(html)
                return {
                    url: imgUrl,
                    nl: nlMatch ? nlMatch[1] : null,
                    fullUrl: fullMatch ? fullMatch[1].replaceAll('&amp;', '&') : null,
                }
            }

            let getImageFromApi = async (first, key, activeNl) => {
                if (key.mpvkey) {
                    let json = await this._postApiWithRetry({
                        'gid': this.parseUrl(comicId).id,
                        "imgkey": key.imageKeys[page],
                        "method": "imagedispatch",
                        "page": page + 1,
                        "mpvkey": key.mpvkey,
                        "nl": activeNl,
                    })
                    if (!json || !json.i) {
                        throw "Invalid imagedispatch response"
                    }
                    let imgUrl = json.i.toString()
                    if (imgUrl.includes('/img/509.gif') || imgUrl.includes('/img/509s.gif')) {
                        throw "Image quota exceeded (509)"
                    }
                    let nextNl = json.s ? json.s.toString() : null
                    // Proactively skip recently failed H@H hosts without wasting a 500 round-trip
                    if (!activeNl && nextNl && this._isBadHost(imgUrl)) {
                        let switched = await this._postApiWithRetry({
                            'gid': this.parseUrl(comicId).id,
                            "imgkey": key.imageKeys[page],
                            "method": "imagedispatch",
                            "page": page + 1,
                            "mpvkey": key.mpvkey,
                            "nl": nextNl,
                        })
                        if (switched && switched.i && !switched.i.toString().includes('/img/509')) {
                            imgUrl = switched.i.toString()
                            nextNl = switched.s ? switched.s.toString() : nextNl
                        }
                    }
                    return {
                        url: imgUrl,
                        nl: nextNl,
                        fullUrl: null,
                    }
                } else {
                    let parseImageKeyFromUrl = (url) => {
                        return url.split("/")[4]
                    }

                    let url = ''
                    if (page < first.urls.length) {
                        url = first.urls[page]
                    } else {
                        let onePageLength = first.urls.length
                        let shouldLoadPage = Math.floor(page / onePageLength)
                        let index = page % onePageLength
                        let thumbnails =
                            await this.comic.loadThumbnails(comicId, shouldLoadPage.toString())
                        url = thumbnails.urls[index]
                    }

                    if (!url) {
                        throw `Page url not found for page ${page}`
                    }

                    // E-Hentai api.php showpage ignores `nl`; real node switching
                    // requires GETing the reader HTML page with `?nl=...`.
                    if (activeNl || state.attempt > 0) {
                        return await getImageFromPageHtml(url, activeNl)
                    }

                    let json = await this._postApiWithRetry({
                        'gid': this.parseUrl(comicId).id,
                        "imgkey": parseImageKeyFromUrl(url),
                        "method": "showpage",
                        "page": page + 1,
                        "showkey": key.showkey,
                    })
                    let i6 = json?.i6 || ""
                    let reg = RegExp("nl\\('(.+?)'\\)").exec(i6)
                    let nextNl = reg ? reg[1] : null
                    let imgUrl = extractImageUrlFromShowpage(json?.i3)
                    if (imgUrl.includes('/img/509.gif') || imgUrl.includes('/img/509s.gif')) {
                        throw "Image quota exceeded (509)"
                    }
                    let fullMatch = /href="(https?:\/\/(?:e-|ex)hentai\.org\/fullimg\/[^"]+)"/i.exec(i6)
                    // Proactively skip known bad H@H host via HTML ?nl= switch
                    if (nextNl && this._isBadHost(imgUrl)) {
                        try {
                            return await getImageFromPageHtml(url, nextNl)
                        } catch (_) {
                            // Fall back to original URL if proactive switch fails
                        }
                    }
                    return {
                        url: imgUrl,
                        nl: nextNl,
                        fullUrl: fullMatch ? fullMatch[1].replaceAll('&amp;', '&') : null,
                    }
                }
            }

            let { first, key } = await resolveKeyAndPage(state.forceRefreshKey)
            let res
            try {
                res = await getImageFromApi(first, key, nl)
            } catch (e) {
                if (!state.forceRefreshKey) {
                    this._runtimeCache.keys.delete(`key::${first.urls[0]}`)
                    await this._sleep(this._backoffMs(state.attempt, 1200, 8000))
                    let refreshed = await resolveKeyAndPage(true)
                    res = await getImageFromApi(refreshed.first, refreshed.key, nl)
                } else {
                    throw e
                }
            }

            let nextAttempt = state.attempt + 1
            let onLoadFailed = async () => {
                this._markBadHost(res.url)
                await this._sleep(this._backoffMs(nextAttempt - 1, 1500, 10000))
                if (nextAttempt >= 4 && res.fullUrl) {
                    return {
                        url: res.fullUrl,
                        headers: {
                            'referer': this.baseUrl,
                        },
                        onLoadFailed: null,
                    }
                }
                return this.comic.onImageLoad(
                    image,
                    comicId,
                    epId,
                    res.nl || nl || null,
                    {
                        attempt: nextAttempt,
                        forceRefreshKey: nextAttempt >= 3,
                    }
                )
            }

            return {
                url: res.url,
                headers: {
                    'referer': this.baseUrl,
                },
                onLoadFailed: onLoadFailed,
            }
        },
        /**
         * [Optional] provide configs for a thumbnail loading
         * @param url {string}
         * @returns {{}}
         */
        onThumbnailLoad: (url) => {
            if(url.includes('s.exhentai.org')) {
                url = url.replace("s.exhentai.org", "ehgt.org")
            }
            return {
                url: url,
                headers: {
                    'referer': this.baseUrl,
                }
            }
        },
        parseComments: (document) => {
            let comments = []
            for(let c of document.querySelectorAll('div.c1')) {
                let name = c.querySelector('div.c3 > a')?.text ?? ""
                let time = c.querySelector('div.c3')?.text?.split("Posted on")?.at(1)?.split('by')?.at(0)?.trim() ?? 'unknown'
                let content = ''
                if(typeof appVersion) {
                    // since 1.0.6, [appVersion] field is available and rich comment is supported
                    content = c.querySelector('div.c6').innerHTML
                } else {
                    content = c.querySelector('div.c6').text
                }
                let score = Number(c.querySelector('div.c5 > span')?.text)
                if(isNaN(score)) {
                    score = null
                }
                let id = c.previousElementSibling?.attributes['name']?.match(/\d+/)[0] ?? '0'
                let isUp = c.querySelector(`a#comment_vote_up_${id}`)?.attributes['style']?.length > 0
                let isDown = c.querySelector(`a#comment_vote_down_${id}`)?.attributes['style']?.length > 0

                comments.push(new Comment({
                    id: id,
                    content: content,
                    time: time,
                    userName: name,
                    score: score,
                    voteStatus: isUp ? 1 : isDown ? -1 : 0,
                }))
            }

            return {
                comments: comments,
                maxPage: 1
            }
        },
        /**
         * [Optional] load comments
         * @param comicId {string}
         * @param subId {string?} - ComicDetails.subId
         * @param page {number}
         * @param replyTo {string?} - commentId to reply, not null when reply to a comment
         * @returns {Promise<{comments: Comment[], maxPage: number?}>}
         */
        loadComments: async (comicId, subId, page, replyTo) => {
            let res = await Network.get(`${comicId}?hc=1`, {
                'cookie': 'nw=1'
            });
            if(res.status !== 200) {
                throw `Invalid status code: ${res.status}`
            }
            let document = new HtmlDocument(res.body)
            let result = this.comic.parseComments(document)
            document.dispose()
            return result
        },
        /**
         * [Optional] send a comment, return any value to indicate success
         * @param comicId {string}
         * @param subId {string?} - ComicDetails.subId
         * @param content {string}
         * @param replyTo {string?} - commentId to reply, not null when reply to a comment
         * @returns {Promise<any>}
         */
        sendComment: async (comicId, subId, content, replyTo) => {
            let res = await Network.post(comicId, {
                'Content-Type': 'application/x-www-form-urlencoded',
                'referer': comicId,
            }, `commenttext_new=${encodeURIComponent(content)}`)
            if(res.status >= 400) {
                throw `Invalid status code: ${res.status}`
            }
            let document = new HtmlDocument(res.body)
            if(document.querySelector('p.br')) {
                throw document.querySelector('p.br').text
            }
            return 'ok'
        },
        /**
         * [Optional] vote a comment
         * @param id {string} - comicId
         * @param subId {string?} - ComicDetails.subId
         * @param commentId {string} - commentId
         * @param isUp {boolean} - true for up, false for down
         * @param isCancel {boolean} - true for cancel, false for vote
         * @returns {Promise<number>} - new score
         */
        voteComment: async (id, subId, commentId, isUp, isCancel) => {
            if(this.apikey == null || this.uid == null) {
                throw "Login required"
            }

            let res = await Network.post(this.apiUrl, {
                'Content-Type': 'application/json'
            }, {
                'gid': this.parseUrl(id).id,
                'token': this.parseUrl(id).token,
                'method': 'votecomment',
                'comment_id': commentId,
                'comment_vote': isUp ? 1 : -1,
                'apikey': this.apikey,
                'apiuid': this.uid,
            })

            let json = JSON.parse(res.body)

            if(json.error) {
                throw json.error
            }

            return json.comment_score
        },
        archive: {
            getArchives: async (cid) => {
                let comicInfo = await this.comic.loadInfo(cid)
                let urlParseResult = this.parseUrl(cid)
                let gid = urlParseResult.id
                let token = urlParseResult.token
                let res = await Network.get(`${this.baseUrl}/archiver.php?gid=${gid}&token=${token}`, {})
                if(res.status !== 200) {
                    throw `Invalid status code: ${res.status}`
                }
                let document = new HtmlDocument(res.body)
                let body = document.querySelector("div#db")
                let index = this.baseUrl.includes("exhentai") ? 1 : 3
                
                let archives = []
                
                // Parse H@H Download options from the table
                let hathTable = document.querySelector("table");
                if (hathTable) {
                    let hathCells = hathTable.querySelectorAll("td");
                    for (let cell of hathCells) {
                        let link = cell.querySelector("a");
                        if (link) {
                            // Extract resolution from onclick attribute
                            let onclick = link.attributes["onclick"];
                            let resolutionMatch = onclick.match(/do_hathdl\('([^']+)'\)/);
                            if (resolutionMatch) {
                                let resolution = resolutionMatch[1];
                                let linkText = link.text;
                                let paragraphs = cell.querySelectorAll("p");
                                let size = paragraphs.length > 1 ? paragraphs[1].text : "Unknown";
                                let cost = paragraphs.length > 2 ? paragraphs[2].text : "Unknown";
                                
                                archives.push({
                                    id: `h@h_${resolution}`,
                                    title: `H@H ${linkText}`,
                                    description: `Size: ${size}, Cost: ${cost}`,
                                });
                            }
                        } else {
                            // Skip disabled options (N/A) - don't add them to the list
                            // This prevents users from accidentally selecting unavailable options
                            let paragraphs = cell.querySelectorAll("p");
                            if (paragraphs.length > 0) {
                                let size = paragraphs.length > 1 ? paragraphs[1].text : "N/A";
                                let cost = paragraphs.length > 2 ? paragraphs[2].text : "N/A";
                                
                                // Only add if both size and cost are available (not "N/A")
                                if (size !== "N/A" && cost !== "N/A") {
                                    let resolutionText = paragraphs[0].text;
                                    archives.push({
                                        id: `h@h_${resolutionText.toLowerCase().replace('x', '')}`,
                                        title: `H@H ${resolutionText}`,
                                        description: `Cost: ${cost}, Size: ${size}`,
                                    });
                                }
                                // If size or cost is "N/A", we simply skip this option
                            }
                        }
                    }
                }
                
                // Original Download
                let origin = body.children[index]?.children[0];
                if (origin) {
                    let originCost = origin.querySelector("div > strong")?.text || "Unknown";
                    let originSize = origin.querySelector("p > strong")?.text || "Unknown";
                    archives.push({
                        id: '0',
                        title: 'Original',
                        description: `Cost: ${originCost}, Size: ${originSize}`,
                    });
                }
                
                // Resample Download
                let resample = body.children[index]?.children[1];
                if (resample) {
                    let resampleCost = resample.querySelector("div > strong")?.text || "Unknown";
                    let resampleSize = resample.querySelector("p > strong")?.text || "Unknown";
                    archives.push({
                        id: '1',
                        title: 'Resample',
                        description: `Cost: ${resampleCost}, Size: ${resampleSize}`,
                    });
                }
                
                document.dispose()
                return archives
            },
            getDownloadUrl: async (cid, aid) => {
                let urlParseResult = this.parseUrl(cid)
                let gid = urlParseResult.id
                let token = urlParseResult.token
                
                // Handle H@H Download options
                if (aid.startsWith('h@h_')) {
                    let resolution = aid.substring(4); // Remove 'h@h_' prefix
                    
                    // For H@H downloads, send the command directly to archiver.php
                    let hathRes = await Network.post(`${this.baseUrl}/archiver.php?gid=${gid}&token=${token}`, {
                        "Content-Type": "application/x-www-form-urlencoded",
                    }, `hathdl_xres=${resolution}`)
                    
                    if (hathRes.status !== 200) {
                        throw `Failed to send H@H download command: ${hathRes.status}`
                    }
                    
                    // Parse response for any error messages
                    let hathDocument = new HtmlDocument(hathRes.body)
                    let errorElement = hathDocument.querySelector("p.br")
                    
                    if (errorElement) {
                        let errorMessage = errorElement.text
                        hathDocument.dispose()
                        
                        if (errorMessage.includes("H@H client")) {
                            throw "You need an H@H client associated with your account to use this feature"
                        } else if (errorMessage.includes("offline")) {
                            throw "Your H@H client appears to be offline. Please start it and try again"
                        } else if (errorMessage.includes("resolution")) {
                            throw "This gallery cannot be downloaded at the selected resolution"
                        } else {
                            throw errorMessage
                        }
                    }
                    
                    // Check for success message or assume success if no error
                    let successMessage = hathDocument.querySelector("p")?.text
                    hathDocument.dispose()
                    
                    let resolutionText = resolution === 'org' ? 'Original' : 
                                       resolution === '800' ? '800x' :
                                       resolution === '1280' ? '1280x' :
                                       resolution === '1920' ? '1920x' :
                                       resolution === '2560' ? '2560x' : resolution;
                    
                    // For H@H downloads, return a special value to indicate remote download
                    // This should close the window without creating a local download task
                    // let message = successMessage && successMessage.includes("successfully") 
                    //     ? `H@H download command sent successfully (${resolutionText}). Check your H@H client.`
                    //     : `H@H download command sent (${resolutionText}). Check your H@H client.`;
                    
                    // // Show success message to user
                    // UI.showMessage(message);
                    
                    // Return empty string to avoid type error and prevent download task creation
                    return "";
                }
                
                // Handle regular downloads (Original and Resample)
                let data;
                switch(aid) {
                    case '0':
                        data = "dltype=org&dlcheck=Download+Original+Archive";
                        break;
                    case '1':
                        data = "dltype=res&dlcheck=Download+Resample+Archive";
                        break;
                    default:
                        throw "Invalid archive type";
                }
                
                let res = await Network.post(`${this.baseUrl}/archiver.php?gid=${gid}&token=${token}`, {
                    "Content-Type": "application/x-www-form-urlencoded",
                }, data)
                if (res.status !== 200) {
                    throw `Invalid status code: ${res.status}`
                }
                let document = new HtmlDocument(res.body)
                let link = document.querySelector("a")?.attributes["href"]
                if(!link) {
                    throw "Failed to get download link"
                }
                let res2 = await Network.get(link, {
                    'http_client': 'dart:io' // The server is uncomfortable with the default client
                })
                document.dispose()
                document = new HtmlDocument(res2.body)
                let link2 = document.querySelector("a")?.attributes["href"]
                document.dispose()
                function getHost(url) {
                    const regex = /^(?:https?:\/\/)?(?:www\.)?([^\/]+)/i;
                    const match = url.match(regex);
                    return match ? match[1] : null;
                }
                let host = getHost(link)
                let resultLink = "https://" + host + link2
                let test = await Network.sendRequest('HEAD', resultLink, {
                    'http_client': 'dart:io',
                }, null)
                if(test.status === 410) {
                    throw "IP quota exhausted."
                }
                return resultLink
            },
        },
        /**
         * [Optional] Handle tag click event
         * @param namespace {string}
         * @param tag {string}
         * @returns {{action: string, keyword: string, param: string?}}
         */
        onClickTag: (namespace, tag) => {
            if (namespace == "Category") {
                const categories = ["misc", "doujinshi", "manga", "artist cg", "game cg", "image set", "cosplay", "asian porn", "non-h", "western"];
                return {
                    page: "search",
                    attributes: {
                        'keyword': "",
                        'options': [categories.indexOf(tag.toLowerCase()).toString(), "", ""]
                    }
                };
            }
            if(tag.includes(' ')) {
                tag = `"${tag}"`
            }
            return {
                // 'search' or 'category'
                action: 'search',
                keyword: `${namespace}:${tag}`,
                // {string?} only for category action
                param: null,
            }
        },
        /**
         * [Optional] Handle links
         */
        link: {
            /**
             * set accepted domains
             */
            domains: [
                'e-hentai.org',
                'exhentai.org'
            ],
            /**
             * parse url to comic id
             * @param url {string}
             * @returns {string | null}
             */
            linkToId: (url) => {
                if(url.includes('?')) {
                    url = url.split('?')[0]
                }
                let reg = RegExp("https?://(e-|ex)hentai.org/g/(\\d+)/(\\w+)/?$")
                let match = reg.exec(url)
                if(match) {
                    return `${this.baseUrl}/g/${match[2]}/${match[3]}/`
                }
                return null
            }
        },
        enableTagsTranslate: true,
    }


    /*
    [Optional] settings related
    Use this.loadSetting to load setting
    ```
    let setting1Value = this.loadSetting('setting1')
    console.log(setting1Value)
    ```
     */
    settings = {
        domain: {
            // title
            title: "domain",
            // type: input, select, switch
            type: "select",
            // options
            options: [
                {
                    value: 'e-hentai.org',
                },
                {
                    value: 'exhentai.org',
                },
            ],
            default: 'e-hentai.org',
        },
        ehevent: {
            title: "ehevent",
            type: "switch",
            default: false
        },
        hvevent: {
            title: "hvevent",
            type: "switch",
            default: false
        },
    }

    // [Optional] translations for the strings in this config
    translation = {
        'zh_CN': {
            "domain": "域名",
            "ehevent": "触发黎明事件",
            "hvevent": "提示HV遭遇战",
            "hentaiverse": "你遇到了怪物！",
            "fight":"战斗",
            "cancel":"取消",
            "language": "语言",
            "artist": "画师",
            "male": "男性",
            "female": "女性",
            "mixed": "混合",
            "other": "其它",
            "parody": "原作",
            "character": "角色",
            "group": "团队",
            "cosplayer": "Coser",
            "reclass": "重新分类",
            "uploader": "上传者",
            "Languages": "语言",
            "Artists": "画师",
            "Characters": "角色",
            "Groups": "团队",
            "Tags": "标签",
            "Parodies": "原作",
            "Categories": "分类",
            "Category": "分类",
            "Min Stars": "最少星星",
            "Language": "语言",
            "H@H Original": "H@H 原版",
            "H@H 800x": "H@H 800x",
            "H@H 1280x": "H@H 1280x", 
            "H@H 1920x": "H@H 1920x",
            "H@H 2560x": "H@H 2560x",
            "Original": "原版",
            "Resample": "重采样",
        },
        'zh_TW': {
            'domain': '域名',
            "ehevent": "觸發黎明事件",
            "hvevent": "提示HV遭遇戰",
            "hentaiverse": "你遇到了怪物！",
            "fight":"戰鬥",
            "cancel":"取消",
            "language": "語言",
            "artist": "畫師",
            "male": "男性",
            "female": "女性",
            "mixed": "混合",
            "other": "其他",
            "parody": "原作",
            "character": "角色",
            "group": "團隊",
            "cosplayer": "Coser",
            "reclass": "重新分類",
            "uploader": "上傳者",
            "Languages": "語言",
            "Artists": "畫師",
            "Characters": "角色",
            "Groups": "團隊",
            "Tags": "標籤",
            "Parodies": "原作",
            "Categories": "分類",
            "Category": "分類",
            "Min Stars": "最少星星",
            "Language": "語言",
            "H@H Original": "H@H 原版",
            "H@H 800x": "H@H 800x",
            "H@H 1280x": "H@H 1280x",
            "H@H 1920x": "H@H 1920x", 
            "H@H 2560x": "H@H 2560x",
            "Original": "原版",
            "Resample": "重採樣",
        },
        'en_US': {
            "domain": "Domain",
            "ehevent": "Trigger Dawn Event",
            "hvevent": "HV Encounter Alert",
            "hentaiverse": "You have encountered a monster!",
            "fight": "Fight",
            "cancel": "Cancel",
            "language": "Language",
            "artist": "Artist",
            "male": "Male",
            "female": "Female",
            "mixed": "Mixed",
            "other": "Other",
            "parody": "Parody",
            "character": "Character",
            "group": "Group",
            "cosplayer": "Cosplayer",
            "reclass": "Reclass",
            "uploader": "Uploader",
            "Languages": "Languages",
            "Artists": "Artists",
            "Characters": "Characters",
            "Groups": "Groups",
            "Tags": "Tags",
            "Parodies": "Parodies",
            "Categories": "Categories",
            "Category": "Category",
            "Min Stars": "Min Stars",
            "Language": "Language",
            "H@H Original": "H@H Original",
            "H@H 800x": "H@H 800x",
            "H@H 1280x": "H@H 1280x",
            "H@H 1920x": "H@H 1920x",
            "H@H 2560x": "H@H 2560x",
            "Original": "Original",
            "Resample": "Resample"
        },
    }
}
