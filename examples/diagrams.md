# When a cache slows you down

Fetching an article takes 40 ms. Checking the cache first costs 10 ms, even when it's empty.

### What happens to one request?

~~~diagram flow
In cache? -> Use copy: yes
In cache? -> Fetch article: no
Fetch article -> Reply
Use copy -> Reply
~~~

Trace the **no** branch. The reader pays for both the lookup and the fetch. The cache saves a copy for next time.

~~~diagram bars
Cache hit: 10 ms
No cache: 40 ms
Cache miss: 50 ms
~~~

A hit saves 30 ms. A miss costs an extra 10 ms.

### Two readers, one article

Alice and Ben open the same article a second apart.

~~~diagram sequence
Reader -> Cache: Alice asks
Cache -> Origin: Fetch article
Origin --> Cache: Article
Cache --> Reader: 50 ms total
Reader -> Cache: Ben asks
Cache --> Reader: 10 ms total
~~~

Ben's request stops at the cache. Together they wait 60 ms instead of 80 ms.

**If Ben asked for a different uncached article, how long would the two readers wait in total?**

~~~answer
~~~

### How many hits pay for the misses?

The solid line shows the average wait per request. Slide your finger along it as more readers ask for articles that are already in the cache.

~~~diagram sketch
arrow 42 212 42 6
arrow 42 212 286 212
label 18 32 60
label 18 62 50
label 18 92 40
label 18 122 30
label 18 152 20
label 18 182 10
label 18 10 ms
line 38 32 42 32
line 38 62 42 62
line 38 92 42 92
line 38 122 42 122
line 38 152 42 152
line 38 182 42 182
dash 42 92 270 92
line 42 62 270 182
dot 42 62
dot 270 182
dot 99 92
dash 99 92 99 212
label 140 44 Break-even
line 128 51 102 88
label 224 81 No cache
label 212 171 With cache
label 42 228 0%
label 99 228 25%
label 156 228 50%
label 213 228 75%
label 270 228 100%
line 99 212 99 216
line 156 212 156 216
line 213 212 213 216
line 270 212 270 216
label 156 250 Share of requests served from cache
~~~

The lines meet at **25%**. One hit saves 30 ms, exactly enough to cover the extra 10 ms on each of three misses.

**Try it.** If lookups take 20 ms, draw the new line on the graph and circle the break-even point.
