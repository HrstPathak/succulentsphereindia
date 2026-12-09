import Image from "next/image";
import Link from "next/link";
import { SHIMMER_BLUR_DATA_URL } from "@/lib/image-placeholder";
import { localMediaAsset } from "@/lib/media";
import { shouldBypassImageOptimization } from "@/lib/imageUrl";

const posts = [
  { image: "e46dc99640-String_Of_Pearls_Elegant_Trailing_Succulent.png", alt: "String of pearls succulent" },
  { image: "27bf3d6711-Chinese_Dunce_cap_Succulent.jpg", alt: "Chinese dunce cap succulent" },
  { image: "b9dc289798-Lime_Green_Sencio.jpg", alt: "Lime green Senecio succulent" },
  { image: "5803e6d87b-Variegated_Gollum_Jade_succulent.jpg", alt: "Variegated Gollum jade succulent" },
  { image: "35726c5377-Haworthia_Cymbiformis_Pallida_Angle_View.png", alt: "Haworthia cymbiformis pallida" },
].map((post, index) => ({ id: index + 1, img: localMediaAsset(`sites/images/${post.image}`), alt: post.alt }));

export default function InstagramFeed() {
  return (
    <section aria-labelledby="instagram" className="">
      <h2 id="instagram" className="text-lg font-serif mb-4 text-center">
        <Link
          href="https://www.instagram.com/succulentsphere/"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:underline"
        >
          Follow Succulent Plant Ideas{" "}
          <span className="font-semibold italic text-[#2e5b3f]"> @succulentsphere</span>
        </Link>
      </h2>
      <div className="flex gap-4 px-4 overflow-x-auto" style={{ scrollbarWidth: "none" }}>
        {posts.map((p) => (
          <div key={p.id} className="w-36 h-36 flex-shrink-0 rounded overflow-hidden bg-white shadow-sm">
            <Image
              src={p.img}
              alt={p.alt}
              unoptimized={shouldBypassImageOptimization(p.img)}
              width={144}
              height={144}
              style={{ objectFit: "cover" }}
              loading="lazy"
              placeholder="blur"
              blurDataURL={SHIMMER_BLUR_DATA_URL}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
