import { NextRequest, NextResponse } from 'next/server';
import { getFirestore } from 'firebase-admin/firestore';
import { initializeFirebaseAdmin } from '@/lib/firebase-admin';
import { invalidateCatalogCache } from '@/lib/commerce';
import { invalidateComboPages } from '@/lib/comboCache';
import { invalidateAdminScopes } from '@/lib/admin-cache';
import { invalidateProductCaches } from '@/lib/cache-invalidation';
import { requireAdmin } from '@/lib/admin-auth';

interface BulkUpdateRequest {
  updates: Array<{
    id: string;
    changes: Record<string, any>;
  }>;
}

export async function POST(req: NextRequest) {
  try {
    await requireAdmin();
    initializeFirebaseAdmin();
    const db = getFirestore();

    const body: BulkUpdateRequest = await req.json();

    if (!body.updates || !Array.isArray(body.updates)) {
      return NextResponse.json(
        { error: 'Invalid request body. Expected updates array.' },
        { status: 400 }
      );
    }

    if (body.updates.length === 0) {
      return NextResponse.json(
        { error: 'No updates provided' },
        { status: 400 }
      );
    }

    // Firestore batches are limited to 500 writes; reject oversized requests
    // before reading documents or building a batch.
    if (body.updates.length > 500) {
      return NextResponse.json(
        { error: 'A maximum of 500 product updates can be sent at once.' },
        { status: 400 }
      );
    }

    // Validate product IDs and changes
    const validUpdates = body.updates.filter(update => {
      if (!update.id || typeof update.id !== 'string') {
        return false;
      }
      if (!update.changes || Object.keys(update.changes).length === 0) {
        return false;
      }
      return true;
    });

    if (validUpdates.length === 0) {
      return NextResponse.json(
        { error: 'No valid updates provided' },
        { status: 400 }
      );
    }

    const productRefs = validUpdates.map((update) =>
      db.collection('products').doc(update.id),
    );
    // Read the current handles for every updated product so path-specific
    // invalidation remains correct for larger batches too. Without these
    // handles, a non-handle edit in a batch would leave its detail page stale.
    const productsBeforeUpdate = await db.getAll(...productRefs);
    const oldHandles = productsBeforeUpdate
      .map((product) => String(product.get('handle') || '').trim())
      .filter(Boolean);
    const oldHandlesById = new Map(
      productsBeforeUpdate.map((product) => [
        product.id,
        String(product.get('handle') || '').trim(),
      ]),
    );

    // Perform batch update
    const batch = db.batch();
    const results = {
      updated: [] as string[],
      failed: [] as Array<{ id: string; error: string }>,
    };

    for (const update of validUpdates) {
      try {
        const docRef = db.collection('products').doc(update.id);

        // Add timestamp and validate data types
        const sanitizedChanges: Record<string, any> = {
          ...update.changes,
          updatedAt: new Date().toISOString(),
        };

        // Remove image-related fields - images should only be updated via dedicated image upload endpoints
        delete sanitizedChanges.image;
        delete sanitizedChanges.images;
        delete sanitizedChanges.imageAlt;

        // Ensure numeric fields are numbers
        if ('price' in sanitizedChanges && sanitizedChanges.price !== undefined) {
          sanitizedChanges.price = Number(sanitizedChanges.price);
        }
        if ('compareAtPrice' in sanitizedChanges && sanitizedChanges.compareAtPrice !== undefined) {
          sanitizedChanges.compareAtPrice = Number(sanitizedChanges.compareAtPrice);
        }
        if ('inventoryQuantity' in sanitizedChanges && sanitizedChanges.inventoryQuantity !== undefined) {
          sanitizedChanges.inventoryQuantity = Number(sanitizedChanges.inventoryQuantity);
        }

        batch.set(docRef, sanitizedChanges, { merge: true });
        results.updated.push(update.id);
      } catch (error) {
        results.failed.push({
          id: update.id,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    await batch.commit();
    invalidateCatalogCache();
    invalidateComboPages();
    invalidateAdminScopes("products");

    const handles = validUpdates.map((update) => {
      const oldHandle = oldHandlesById.get(update.id) || '';
      return String(update.changes.handle ?? oldHandle).trim();
    }).filter(Boolean);
    const handleChanged = validUpdates.some((update) => {
      const oldHandle = oldHandlesById.get(update.id) || '';
      return update.changes.handle !== undefined &&
        String(update.changes.handle).trim() !== oldHandle;
    });
    const cache = await invalidateProductCaches({
      handles,
      oldHandles,
      scope: 'product',
      // Each affected handle is known above. Invalidating the whole dynamic
      // product route for a batch would stale every generated product page,
      // even when the batch only changed a small subset.
      allProductPages: false,
      includeSitemap: handleChanged,
    });

    return NextResponse.json({
      success: true,
      message: `Successfully updated ${results.updated.length} product(s)`,
      results,
      cache,
    });
  } catch (error) {
    if ((error as Error)?.message === 'UNAUTHENTICATED' || (error as Error)?.message === 'ADMIN_REQUIRED') {
      return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    }
    console.error('Bulk update error:', error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Internal server error',
      },
      { status: 500 }
    );
  }
}
